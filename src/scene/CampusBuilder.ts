import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { CAMPUS_CONFIG } from '../config';
import type { CampusBuildResult, ColliderBox } from '../types';
import {
  applyWorldBoxUVs,
  injectWorldDetailShader,
  type ProceduralPBR,
} from './ProceduralPBR';
import type { GpuPBRGenerator } from './GpuPBRGenerator';
import { restoreHallColor, TeachingHallFinishes } from './TeachingHallFinishes';

const NON_COLLIDER_KEYWORDS = [
  'ground',
  'floor',
  'terrain',
  'road',
  'grass',
  'track',
  'sky',
  'no_collider',
];

const GROUND_RECEIVER_KEYWORDS = [
  'ground_',
  'road_',
  'grass_',
  'track_',
];

const LEGACY_OBSERVATORY_PARTS = [
  'building_observatory_tower', 'building_science_west', 'building_science_east', 'no_collider_science_porch',
];

/**
 * 负责构建占位校园场景，并加载 Blender 导出的 campus.glb 模型：
 * - 自动为所有地面/建筑生成 1:1 真实米制世界空间投影 UV
 * - 注入全套程序化 512x512 PBR 贴图（Albedo + Normal + Roughness）
 * - 注入 Saltline 风格世界空间宏观变化、接地 AO 与夜晚积水反光
 * - 地面只接收阴影不投射阴影，彻底根除广场斜纹阴影伪影
 */
export class CampusBuilder {
  private readonly gltfLoader: GLTFLoader;
  private readonly dracoLoader: DRACOLoader;
  private readonly pbr: ProceduralPBR;
  private readonly gpuPbr: GpuPBRGenerator;
  private hallFinishes?: TeachingHallFinishes;

  private readonly enhancedMaterials = new Set<THREE.Material>();
  private readonly entranceLamps: THREE.PointLight[] = [];
  private readonly hallLightSockets: THREE.Vector3[] = [];
  private readonly hallInteriorFloors: THREE.Box3[] = [];
  private readonly hallLights = new Set<THREE.MeshStandardMaterial>();
  private readonly windowMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly lampGlowMaterials: THREE.MeshStandardMaterial[] = [];

  constructor(pbr: ProceduralPBR, gpuPbr: GpuPBRGenerator) {
    this.pbr = pbr;
    this.gpuPbr = gpuPbr;
    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(CAMPUS_CONFIG.DRACO_DECODER_PATH);

    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);
  }

  /**
   * 昼夜切换时动态调整材质光影表现：
   * - 黑夜：全局雨夜湿润与水平面镜面积水反光激活、路灯发光、教学楼窗户透出室内暖光
   * - 白天：干燥自然日照质感 + 天光玻璃反射
   */
  public applyModeVisuals(mode: 'day' | 'night'): void {
    const isNight = mode === 'night';
    this.pbr.sharedUniforms.uWetness.value = isNight ? 0.88 : 0.0;

    for (const lamp of this.entranceLamps) lamp.intensity = isNight ? 24 : 0;
    for (const mat of this.hallLights) {
      mat.emissiveIntensity = isNight ? (mat.name === 'Hall_Opal' ? 2 : 0.78) : 0.06;
    }

    for (const mat of this.windowMaterials) {
      if (isNight) {
        mat.emissive.setHex(0x6e532b);
        mat.emissiveIntensity = 0.45;
        mat.roughness = 0.1;
        mat.envMapIntensity = 1.5;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0.0;
        mat.roughness = 0.14;
        mat.envMapIntensity = 1.7;
      }
    }

    for (const mat of this.lampGlowMaterials) {
      if (isNight) {
        mat.emissive.setHex(0xffc970);
        mat.emissiveIntensity = 3.2;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0.0;
      }
    }
  }

  /** 首层沿用入口的两盏点光源，只照亮玩家附近灯位，避免增加全校园着色器的光源数。 */
  public updateHallLighting(player: THREE.Vector3, mode: 'day' | 'night'): void {
    if (this.hallLightSockets.length < 2) return;
    const inside = this.hallInteriorFloors.some(({ min, max }) =>
      player.x >= min.x && player.x <= max.x && player.z >= min.z && player.z <= max.z);
    if (!inside) {
      for (let i = 0; i < this.entranceLamps.length; i++) {
        const lamp = this.entranceLamps[i];
        lamp.position.set(i === 0 ? -106.1 : -97.4, 3.22, 2.3);
        lamp.color.setHex(0xffc98a);
        lamp.intensity = mode === 'night' ? 24 : 0;
        lamp.distance = 10;
      }
      return;
    }

    let nearest = -1;
    let second = -1;
    let firstDistance = Infinity;
    let secondDistance = Infinity;
    for (let i = 0; i < this.hallLightSockets.length; i++) {
      const point = this.hallLightSockets[i];
      const distance = (point.x - player.x) ** 2 + (point.z - player.z) ** 2;
      if (distance < firstDistance) {
        second = nearest;
        secondDistance = firstDistance;
        nearest = i;
        firstDistance = distance;
      } else if (distance < secondDistance) {
        second = i;
        secondDistance = distance;
      }
    }
    for (let i = 0; i < this.entranceLamps.length; i++) {
      const lamp = this.entranceLamps[i];
      lamp.position.copy(this.hallLightSockets[i === 0 ? nearest : second]);
      lamp.color.setHex(0xffead3);
      lamp.intensity = mode === 'night' ? 9 : 13;
      lamp.distance = 7.7;
    }
  }

  public async buildCampus(scene: THREE.Scene): Promise<CampusBuildResult> {
    if (CAMPUS_CONFIG.USE_CUSTOM_CAMPUS_MODEL) {
      try {
        const result = await this.loadCustomCampusModel(CAMPUS_CONFIG.CUSTOM_MODEL_PATH);
        scene.add(result.campusGroup);
        return result;
      } catch (err) {
        console.warn(
          `[CampusBuilder] 加载自定义模型 "${CAMPUS_CONFIG.CUSTOM_MODEL_PATH}" 失败，已自动回退到占位校园场景。`,
          err
        );
        const fallback = this.buildPlaceholderCampus();
        fallback.warning = `未找到 ${CAMPUS_CONFIG.CUSTOM_MODEL_PATH}，已自动回退到占位校园场景`;
        scene.add(fallback.campusGroup);
        return fallback;
      }
    }

    const placeholder = this.buildPlaceholderCampus();
    scene.add(placeholder.campusGroup);
    return placeholder;
  }

  private async loadCustomCampusModel(url: string): Promise<CampusBuildResult> {
    const [gltf, corridor, finishes, streetLampModel, observatory, landscape] = await Promise.all([
      this.gltfLoader.loadAsync(url),
      this.gltfLoader.loadAsync('/models/teaching-hall-corridor.glb')
        .catch((err) => {
          console.warn('[CampusBuilder] 首层走廊加载失败，使用原教学楼。', err);
          return undefined;
        }),
      TeachingHallFinishes.load(this.pbr.sharedUniforms.uWetness, this.pbr.anisotropy)
        .catch((err) => {
          console.warn('[CampusBuilder] 教学楼精修贴图不可用，继续使用原材质。', err);
          return undefined;
        }),
      this.gltfLoader.loadAsync('/models/campus-street-lamps.glb').catch((err) => {
        console.warn('[CampusBuilder] 新路灯模型加载失败，使用校园原路灯。', err);
        return undefined;
      }),
      this.gltfLoader.loadAsync('/models/science-observatory.glb').catch((err) => {
        console.warn('[CampusBuilder] 天文台外部模型加载失败，沿用原科技楼。', err);
        return undefined;
      }),
      this.gltfLoader.loadAsync('/models/campus-landscape.glb').catch((err) => {
        console.warn('[CampusBuilder] 花园景观未加载，保留原亭。', err);
        return undefined;
      }),
    ]);
    this.hallFinishes = finishes;
    this.pbr.sharedUniforms.reflection = finishes?.reflection;
    const campusGroup = new THREE.Group();
    campusGroup.name = 'CustomCampusRoot';
    campusGroup.add(gltf.scene);
    campusGroup.updateMatrixWorld(true);

    const colliders: ColliderBox[] = [];
    const environmentMeshes: THREE.Object3D[] = [];
    const streetLampEmitters: THREE.Vector3[] = [];
    const streetLampMeshes: THREE.Mesh[] = [];
    if (streetLampModel) {
      streetLampModel.scene.updateMatrixWorld(true);
      streetLampModel.scene.traverse((obj) => {
        if (obj.name.startsWith('StreetLampEmitter_')) {
          streetLampEmitters.push(obj.getWorldPosition(new THREE.Vector3()));
        } else if (obj instanceof THREE.Mesh) {
          streetLampMeshes.push(obj);
        }
      });
    }
    // 灯壳和定位点都存在时，再用新灯替换校园 GLB 中的原灯杆和灯罩。
    const hasStreetLamps = streetLampMeshes.length > 0 && streetLampEmitters.length > 0;
    if (hasStreetLamps && streetLampModel) {
      streetLampModel.scene.name = 'CampusStreetLamps';
      campusGroup.add(streetLampModel.scene);
      for (const mesh of streetLampMeshes) {
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mesh.castShadow = materials.some((mat) => mat.name !== 'StreetLampLED' && mat.name !== 'StreetLampDiffuser');
        mesh.receiveShadow = true;
        environmentMeshes.push(mesh);
        for (const mat of materials) {
          if (mat instanceof THREE.MeshStandardMaterial && mat.name === 'StreetLampLED') this.lampGlowMaterials.push(mat);
        }
      }
    }

    const hasNewObservatory = !!observatory?.scene.getObjectByName('Observatory_Exterior') &&
      ['West', 'Tower', 'East'].every((part) => observatory.scene.getObjectByName(`Collider_Observatory_${part}`));
    const hasCourtyardPavilions = hasNewObservatory && !!observatory?.scene.getObjectByName('Observatory_CourtyardPavilions');
    if (observatory && hasNewObservatory) {
      this.installObservatory(observatory.scene, campusGroup, colliders, environmentMeshes);
    }

    // 原亭是可穿行的装饰网格，新亭与园路边石也只加入环境，不增加整座亭子的盒状碰撞。
    const pavilion = landscape?.scene.getObjectByName('Garden_Pavilion');
    if (landscape && pavilion) {
      campusGroup.add(landscape.scene);
      landscape.scene.updateMatrixWorld(true);
      landscape.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.castShadow = obj.receiveShadow = true;
        environmentMeshes.push(obj);
      });
    }

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      const lowerName = obj.name.toLowerCase();
      const parentName = obj.parent?.name.toLowerCase() ?? '';
      const combinedName = `${parentName} ${lowerName}`;
      if (pavilion && combinedName.includes('no_collider_garden_pavilion')) {
        obj.visible = false;
        return;
      }

      // 南门由独立模型及通道设施接管，跳过校园文件里的旧门体和旧碰撞。
      if (combinedName.includes('maingate_')) {
        obj.visible = false;
        return;
      }
      if (hasStreetLamps && combinedName.includes('no_collider_campus_lamps')) {
        obj.visible = false;
        return;
      }
      if (hasNewObservatory && LEGACY_OBSERVATORY_PARTS.some((part) => combinedName.includes(part))) {
        obj.visible = false;
        return;
      }
      // 原庭院网格还包括石台和雕塑，只隐藏已替换的红色屋顶与木柱。
      if (hasCourtyardPavilions && combinedName.includes('no_collider_science_corridor')) {
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        if (materials.every((mat) => mat.name === 'RoofRed' || mat.name === 'PavilionWood')) {
          obj.visible = false;
          return;
        }
      }
      // 新模型带独立地板和墙体，旧教学楼的整块封闭碰撞不能继续挡在门廊上。
      if (corridor && (
        combinedName.includes('building_main_')
        || combinedName.includes('ground_mainbldg_steps')
        || combinedName.includes('no_collider_mainbldg_banner')
      )) {
        obj.visible = false;
        return;
      }

      const isDedicatedCollider =
        lowerName.startsWith('collider_') || parentName.startsWith('collider_');

      if (isDedicatedCollider) {
        obj.visible = false;
      } else {
        const isGroundSurface = GROUND_RECEIVER_KEYWORDS.some((kw) => combinedName.includes(kw));
        // 地面、道路、广场、草地仅接收阴影不投射阴影，彻底消除广场斜纹阴影伪影
        obj.castShadow = !isGroundSurface;
        obj.receiveShadow = true;
        environmentMeshes.push(obj);
        this.applyPBRToMesh(obj, combinedName);
        this.hallFinishes?.applyApproachPaving(obj);
      }

      const skipCollider = NON_COLLIDER_KEYWORDS.some((kw) => combinedName.includes(kw));
      if (!skipCollider) {
        const box = new THREE.Box3().setFromObject(obj);
        if (!box.isEmpty()) {
          const size = new THREE.Vector3();
          box.getSize(size);
          if (size.y > 0.35 || isDedicatedCollider) {
            colliders.push({
              id: obj.name || `custom-mesh-${colliders.length}`,
              box,
            });
          }
        }
      }
    });

    try {
      const hall = corridor ?? await this.gltfLoader.loadAsync('/models/teaching-hall.glb');
      campusGroup.add(hall.scene);
      hall.scene.updateWorldMatrix(true, true);
      for (const x of [-106.1, -97.4]) {
        const lamp = new THREE.PointLight(0xffc98a, 0, 10, 2);
        lamp.position.set(x, corridor ? 3.22 : 3.8, 2.3);
        hall.scene.add(lamp);
        this.entranceLamps.push(lamp);
      }
      hall.scene.traverse((obj) => {
        const name = obj.name.toLowerCase();
        if (name.startsWith('lightsocket_hall_')) {
          this.hallLightSockets.push(obj.getWorldPosition(new THREE.Vector3()));
          return;
        }
        if (!(obj instanceof THREE.Mesh)) return;
        const isWalkable = name.startsWith('walk_hall_');
        if (isWalkable || name.startsWith('collider_hall_')) {
          obj.visible = false;
          const box = new THREE.Box3().setFromObject(obj);
          if (!box.isEmpty()) {
            colliders.push({ id: obj.name, box, walkable: isWalkable });
            if (name === 'walk_hall_corridor' || name === 'walk_hall_lobby') this.hallInteriorFloors.push(box);
          }
          return;
        }
        obj.castShadow = true;
        obj.receiveShadow = true;
        environmentMeshes.push(obj);
        if (corridor) this.hallFinishes?.applyHall(obj);
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of materials) {
          if (corridor && mat instanceof THREE.MeshStandardMaterial) {
            restoreHallColor(mat);
            if (mat.name.includes('窗玻璃')) this.applyClassroomGlass(mat);
          }
          if (mat instanceof THREE.MeshStandardMaterial && ['Hall_Occupied', 'Hall_Opal', 'Hall_Clock_face'].includes(mat.name)) {
            this.hallLights.add(mat);
          }
        }
      });
    } catch (err) {
      console.warn('[CampusBuilder] 教学楼立面未加载，保留原教学楼。', err);
    }

    this.addBoundaryCollidersOnly(colliders);

    return {
      campusGroup,
      colliders,
      environmentMeshes,
      streetLampEmitters: hasStreetLamps ? streetLampEmitters : undefined,
      usedCustomModel: true,
    };
  }

  /** 接入科技楼外部与门廊台阶碰撞。外立面采用 Blender 内随模型导出的材质。 */
  private installObservatory(
    observatory: THREE.Group,
    root: THREE.Group,
    colliders: ColliderBox[],
    environmentMeshes: THREE.Object3D[],
  ): void {
    observatory.name = 'ScienceObservatory';
    root.add(observatory);
    observatory.updateMatrixWorld(true);
    observatory.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const walkable = obj.name.startsWith('Walk_Observatory_');
      if (walkable || obj.name.startsWith('Collider_Observatory_')) {
        obj.visible = false;
        const box = new THREE.Box3().setFromObject(obj);
        if (!box.isEmpty()) colliders.push({ id: obj.name, box, walkable });
        return;
      }
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      const isContactShadow = materials.every((mat) => mat.name === 'Observatory_DomeContactShadow');
      obj.castShadow = !isContactShadow && !materials.some((mat) => mat.name === 'Observatory_SampleGlazing');
      obj.receiveShadow = true;
      if (!isContactShadow) environmentMeshes.push(obj);
      for (const mat of materials) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (mat.name === 'Observatory_SampleGlazing') {
          this.applyObservatoryGlazing(mat);
        } else if (/Observatory_.*(Glass|Pane)/.test(mat.name)) {
          this.applyClassroomGlass(mat);
        }
      }
    });
  }

  /** 按楼层和开间改变窗后明暗，保留原窗框、玻璃颜色及天空反射。 */
  private applyClassroomGlass(material: THREE.MeshStandardMaterial): void {
    if (this.enhancedMaterials.has(material)) return;
    this.enhancedMaterials.add(material);
    material.roughness = 0.17;
    material.metalness = 0.32;
    material.emissive.setHex(0xffc47c);
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uRain = this.pbr.sharedUniforms.uWetness;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPane;')
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
          vPane = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPane;\nuniform float uRain;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          vec2 room = floor(vec2((vPane.x + 101.75) / 7.2, (vPane.y - 0.15) / 3.54));
          float occupied = fract(sin(dot(room, vec2(12.97, 37.61))) * 4375.54);
          float upper = fract((vPane.y - 0.15) / 3.54);
          diffuseColor.rgb *= mix(0.48, 1.0, occupied) * (0.68 + 0.32 * upper);
          totalEmissiveRadiance *= uRain * smoothstep(0.57, 0.72, occupied)
            * (0.12 + 0.39 * upper) * vec3(1.0, 0.86 + 0.3 * occupied, 1.0);`);
    };
    material.customProgramCacheKey = () => 'classroom-glazing';
  }

  /** 正视能看见退进的暗底，斜视逐渐以原天空环境反射为主。 */
  private applyObservatoryGlazing(material: THREE.MeshStandardMaterial): void {
    material.transparent = true;
    material.depthWrite = false;
    material.opacity = 1;
    material.envMapIntensity = .82;
    material.onBeforeCompile = (shader) => {
      // 利用已有环境贴图和视角调节透光比例，不增加折射或反射渲染通道。
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        #include <opaque_fragment>
        float viewFacing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        float grazing = pow(1.0 - viewFacing, 2.1);
        gl_FragColor.a = mix(0.32, 0.93, grazing);`);
    };
    material.customProgramCacheKey = () => 'observatory-sample-glazing';
  }

  /**
   * 为加载的 Mesh 分配世界空间 UV 与高精 PBR 材质贴图 + 世界细节着色器
   */
  private applyPBRToMesh(mesh: THREE.Mesh, combinedName: string): void {
    // 1. 专属书法牌匾（保留 Blender 展开的 [0..1] UV，不可覆写为世界投影 UV）
    if (combinedName.includes('motto_plaque_face')) {
      const plaqueMat = new THREE.MeshStandardMaterial({
        map: this.pbr.mottoPlaqueMap,
        normalMap: this.pbr.granite.normalMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughness: 0.72,
        metalness: 0.08,
      });
      mesh.material = plaqueMat;
      mesh.castShadow = false;
      return;
    }

    if (combinedName.includes('maingate_sign_face')) {
      const signMat = new THREE.MeshStandardMaterial({
        map: this.pbr.gateSignMap,
        normalMap: this.pbr.granite.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughness: 0.62,
        metalness: 0.06,
        emissive: new THREE.Color(0x281e1c),
        emissiveIntensity: 0.14,
      });
      mesh.material = signMat;
      mesh.castShadow = false;
      return;
    }

    if (combinedName.includes('mainbldg_banner')) {
      const bannerMat = new THREE.MeshStandardMaterial({
        map: this.pbr.mainBannerMap,
        roughness: 0.55,
        metalness: 0.1,
        emissive: new THREE.Color(0x3a0c0a),
        emissiveIntensity: 0.18,
      });
      mesh.material = bannerMat;
      mesh.castShadow = false;
      return;
    }

    // 2. 在 UV0 上按真实物理米制尺寸生成世界三平面盒式投影 UV（保留 Blender 导出的 UV1 Cycles AO 通道！）
    const tileMeters = this.pickTileMeters(combinedName);
    applyWorldBoxUVs(mesh, tileMeters);

    // 3. 为不同材质类型匹配对应的 Albedo + Normal + Roughness PBR 贴图与世界细节着色器
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      if (this.enhancedMaterials.has(m)) continue;
      this.enhancedMaterials.add(m);

      // 若该精修建筑带有 Blender Cycles 烘焙的 AO 贴图 (uv1)，启用高权重环境遮蔽并降低程序化重复压暗
      const hasBakedAO = Boolean(m.aoMap);
      if (hasBakedAO && m.aoMap) {
        m.aoMapIntensity = 0.88;
        m.aoMap.anisotropy = this.pbr.anisotropy;
      }
      const wallGroundAO = hasBakedAO ? 0.16 : 0.4;

      const matName = m.name.toLowerCase();

      if (matName.includes('plaza')) {
        m.map = this.gpuPbr.pavers.map;
        m.normalMap = this.gpuPbr.pavers.normalMap;
        m.normalScale.setScalar(0.65);
        m.roughnessMap = this.gpuPbr.pavers.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.95;
        m.metalness = 0;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          groundAOStrength: 0.22,
          macroVariation: 0.12,
        });
      } else if (matName.includes('road')) {
        m.map = this.gpuPbr.asphalt.map;
        m.normalMap = this.gpuPbr.asphalt.normalMap;
        m.normalScale.setScalar(0.45);
        m.roughnessMap = this.gpuPbr.asphalt.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.95;
        m.metalness = 0;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          asphalt: true,
          groundAOStrength: 0.18,
          macroVariation: 0.26,
        });
      } else if (matName.includes('grassbase') || matName.includes('parklawn')) {
        m.map = this.pbr.grass.map;
        m.normalMap = this.pbr.grass.normalMap;
        m.normalScale = new THREE.Vector2(1.0, 1.0);
        m.roughnessMap = this.pbr.grass.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.95;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: 0.12,
          macroVariation: 0.2,
        });
      } else if (matName.includes('footballturf')) {
        m.map = this.pbr.turf.map;
        m.normalMap = this.pbr.turf.normalMap;
        m.normalScale = new THREE.Vector2(0.7, 0.7);
        m.roughnessMap = this.pbr.turf.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.92;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: 0.08,
          macroVariation: 0.08,
        });
      } else if (matName.includes('trackred')) {
        m.map = this.pbr.track.map;
        m.normalMap = this.pbr.track.normalMap;
        m.normalScale = new THREE.Vector2(0.85, 0.85);
        m.roughnessMap = this.pbr.track.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.88;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          groundAOStrength: 0.1,
          macroVariation: 0.1,
        });
      } else if (matName.includes('wallbrick')) {
        m.map = this.gpuPbr.brick.map;
        m.normalMap = this.gpuPbr.brick.normalMap;
        m.normalScale = new THREE.Vector2(1.15, 1.15);
        m.roughnessMap = this.gpuPbr.brick.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.86;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: wallGroundAO,
          macroVariation: 0.1,
        });
      } else if (matName.includes('granitewhite')) {
        m.map = this.gpuPbr.whiteGranite.map;
        m.normalMap = this.gpuPbr.whiteGranite.normalMap;
        m.normalScale = new THREE.Vector2(0.95, 0.95);
        m.roughnessMap = this.gpuPbr.whiteGranite.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.7;
        m.envMapIntensity = 1.0;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: wallGroundAO,
          macroVariation: 0.08,
        });
      } else if (matName.includes('stonemonument')) {
        m.map = this.gpuPbr.concrete.map;
        m.normalMap = this.gpuPbr.concrete.normalMap;
        m.normalScale = new THREE.Vector2(1.05, 1.05);
        m.roughnessMap = this.gpuPbr.concrete.roughnessMap;
        m.roughness = 0.82;
        m.envMapIntensity = 0.95;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: wallGroundAO,
          macroVariation: 0.08,
        });
      } else if (matName.includes('windowglass') || matName.includes('curtainglass')) {
        m.map = this.pbr.windowPane.map;
        m.normalMap = this.pbr.windowPane.normalMap;
        m.normalScale = new THREE.Vector2(0.75, 0.75);
        m.roughnessMap = this.pbr.windowPane.roughnessMap;
        if (matName.includes('windowglass')) {
          m.color.setHex(0xffffff);
        }
        m.metalness = matName.includes('curtainglass') ? 0.34 : 0.25;
        m.roughness = matName.includes('curtainglass') ? 0.1 : 0.14;
        m.envMapIntensity = matName.includes('curtainglass') ? 1.95 : 1.7;
        this.windowMaterials.push(m);
      } else if (matName.includes('solarpanel')) {
        m.roughness = 0.18;
        m.metalness = 0.38;
        m.envMapIntensity = 1.75;
      } else if (
        matName.includes('flag') ||
        matName.includes('couplet') ||
        matName.includes('linewhite') ||
        matName.includes('lineyellow') ||
        matName.includes('matblue') ||
        matName.includes('corridordark')
      ) {
        // 彩旗、喜庆对联、交通/跑道标线、跳高海绵垫、外廊深暗内影墙保持纯正原色
        m.roughness = matName.includes('corridordark') ? 0.94 : 0.72;
        m.envMapIntensity = 0.6;
      } else if (
        matName.includes('stainless') ||
        matName.includes('metalpole') ||
        matName.includes('roofblue') ||
        matName.includes('domewhite') ||
        matName.includes('marblewhite')
      ) {
        // 金属构架、主席台亮蓝飞翼大雨棚、天文台圆顶与汉白玉雕塑保留细腻光泽与原色
        m.envMapIntensity = matName.includes('stainless') ? 1.65 : 1.25;
      } else if (matName.includes('lampglow')) {
        this.lampGlowMaterials.push(m);
      } else if (matName.includes('pondwater')) {
        m.roughness = 0.06;
        m.metalness = 0.25;
        m.envMapIntensity = 2.2;
      } else if (matName.includes('gold')) {
        m.envMapIntensity = 1.85;
      } else {
        // 其余教学楼外墙涂料 / 淡蓝白瓷砖 / 暖米黄外墙 / 酒红屋檐 / 混凝土看台 / 围墙
        m.map = this.gpuPbr.plaster.map;
        m.normalMap = this.gpuPbr.plaster.normalMap;
        m.normalScale = new THREE.Vector2(0.85, 0.85);
        m.roughnessMap = this.gpuPbr.plaster.roughnessMap;
        m.roughness = 0.85;
        m.envMapIntensity = 0.85;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: wallGroundAO,
          macroVariation: 0.1,
        });
      }

      m.needsUpdate = true;
    }
  }

  private pickTileMeters(combinedName: string): number {
    if (combinedName.includes('plaza')) return 2.4;
    if (combinedName.includes('road')) return 3.5;
    if (combinedName.includes('football')) return 14.0;
    if (combinedName.includes('grass') || combinedName.includes('park')) return 4.8;
    if (combinedName.includes('track')) return 3.2;
    if (combinedName.includes('monument') || combinedName.includes('flagpole')) return 2.4;
    return 3.6;
  }

  /**
   * 回退占位校园场景（当 USE_CUSTOM_CAMPUS_MODEL 为 false 时使用）
   */
  private buildPlaceholderCampus(): CampusBuildResult {
    const campusGroup = new THREE.Group();
    campusGroup.name = 'PlaceholderCampus';

    const colliders: ColliderBox[] = [];
    const environmentMeshes: THREE.Object3D[] = [];

    const registerStaticBox = (
      id: string,
      mesh: THREE.Mesh,
      addCollider = true
    ): void => {
      mesh.castShadow = addCollider;
      mesh.receiveShadow = true;
      campusGroup.add(mesh);
      environmentMeshes.push(mesh);

      if (addCollider) {
        mesh.updateMatrixWorld(true);
        colliders.push({
          id,
          box: new THREE.Box3().setFromObject(mesh),
        });
      }
    };

    const groundMat = new THREE.MeshStandardMaterial({
      map: this.pbr.grass.map,
      normalMap: this.pbr.grass.normalMap,
      roughnessMap: this.pbr.grass.roughnessMap,
      roughness: 0.92,
    });
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(CAMPUS_CONFIG.WORLD_SIZE, CAMPUS_CONFIG.WORLD_SIZE),
      groundMat
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = 'campus_ground';
    applyWorldBoxUVs(ground, 4.5);
    campusGroup.add(ground);
    environmentMeshes.push(ground);

    const mainBuilding = new THREE.Mesh(
      new THREE.BoxGeometry(32, 12, 12),
      new THREE.MeshStandardMaterial({ map: this.pbr.plaster.map, roughness: 0.8 })
    );
    mainBuilding.position.set(0, 6, -26);
    registerStaticBox('main-teaching-building', mainBuilding, true);

    const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ab, roughness: 0.88 });
    const half = CAMPUS_CONFIG.HALF_WORLD;
    const wallSpecs = [
      { id: 'wall-north', w: CAMPUS_CONFIG.WORLD_SIZE + 1, h: 3.8, d: 1, x: 0, z: -half },
      { id: 'wall-south', w: CAMPUS_CONFIG.WORLD_SIZE + 1, h: 3.8, d: 1, x: 0, z: half },
      { id: 'wall-west', w: 1, h: 3.8, d: CAMPUS_CONFIG.WORLD_SIZE + 1, x: -half, z: 0 },
      { id: 'wall-east', w: 1, h: 3.8, d: CAMPUS_CONFIG.WORLD_SIZE + 1, x: half, z: 0 },
    ];
    for (const w of wallSpecs) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w.w, w.h, w.d), wallMat);
      wall.position.set(w.x, w.h / 2, w.z);
      registerStaticBox(w.id, wall, true);
    }

    return {
      campusGroup,
      colliders,
      environmentMeshes,
      usedCustomModel: false,
    };
  }

  private addBoundaryCollidersOnly(colliders: ColliderBox[]): void {
    const hx = CAMPUS_CONFIG.HALF_WORLD_X;
    const hz = CAMPUS_CONFIG.HALF_WORLD_Z;
    const h = 12;
    const t = 1;
    colliders.push(
      { id: 'bound-north', box: new THREE.Box3(new THREE.Vector3(-hx, 0, -hz - t), new THREE.Vector3(hx, h, -hz)) },
      { id: 'bound-south', box: new THREE.Box3(new THREE.Vector3(-hx, 0, hz), new THREE.Vector3(hx, h, hz + t)) },
      { id: 'bound-west', box: new THREE.Box3(new THREE.Vector3(-hx - t, 0, -hz), new THREE.Vector3(-hx, h, hz)) },
      { id: 'bound-east', box: new THREE.Box3(new THREE.Vector3(hx, 0, -hz), new THREE.Vector3(hx + t, h, hz)) }
    );
  }

  public dispose(): void {
    this.dracoLoader.dispose();
    this.hallFinishes?.dispose();
  }

  public updateHallReflections(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    this.hallFinishes?.updateReflection(renderer, scene, camera, this.hallInteriorFloors);
  }
}

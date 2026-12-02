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

  private readonly enhancedMaterials = new Set<THREE.Material>();
  private readonly windowMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly lampGlowMaterials: THREE.MeshStandardMaterial[] = [];

  constructor(pbr: ProceduralPBR) {
    this.pbr = pbr;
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
    const gltf = await this.gltfLoader.loadAsync(url);
    const campusGroup = new THREE.Group();
    campusGroup.name = 'CustomCampusRoot';
    campusGroup.add(gltf.scene);
    campusGroup.updateMatrixWorld(true);

    const colliders: ColliderBox[] = [];
    const environmentMeshes: THREE.Object3D[] = [];

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      const lowerName = obj.name.toLowerCase();
      const parentName = obj.parent?.name.toLowerCase() ?? '';
      const combinedName = `${parentName} ${lowerName}`;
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

    this.addBoundaryCollidersOnly(colliders);

    return {
      campusGroup,
      colliders,
      environmentMeshes,
      usedCustomModel: true,
    };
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
        roughness: 0.35,
        metalness: 0.45,
        emissive: new THREE.Color(0x3a2408),
        emissiveIntensity: 0.25,
      });
      mesh.material = signMat;
      mesh.castShadow = false;
      return;
    }

    // 2. 其余无 UV 的网格按真实物理米制尺寸生成世界三平面盒式投影 UV
    const tileMeters = this.pickTileMeters(combinedName);
    applyWorldBoxUVs(mesh, tileMeters);

    // 3. 为不同材质类型匹配对应的 Albedo + Normal + Roughness PBR 贴图与世界细节着色器
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      if (this.enhancedMaterials.has(m)) continue;
      this.enhancedMaterials.add(m);

      const matName = m.name.toLowerCase();

      if (matName.includes('plaza')) {
        m.map = this.pbr.plazaPavers.map;
        m.normalMap = this.pbr.plazaPavers.normalMap;
        m.normalScale = new THREE.Vector2(0.95, 0.95);
        m.roughnessMap = this.pbr.plazaPavers.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.88;
        m.metalness = 0.04;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          groundAOStrength: 0.22,
          macroVariation: 0.12,
        });
      } else if (matName.includes('road')) {
        m.map = this.pbr.asphalt.map;
        m.normalMap = this.pbr.asphalt.normalMap;
        m.normalScale = new THREE.Vector2(0.9, 0.9);
        m.roughnessMap = this.pbr.asphalt.roughnessMap;
        m.color.setHex(0xffffff);
        m.roughness = 0.9;
        m.metalness = 0.03;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          groundAOStrength: 0.18,
          macroVariation: 0.16,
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
      } else if (matName.includes('wallbrick') || matName.includes('roofred')) {
        m.map = this.pbr.brick.map;
        m.normalMap = this.pbr.brick.normalMap;
        m.normalScale = new THREE.Vector2(1.05, 1.05);
        m.roughnessMap = this.pbr.brick.roughnessMap;
        m.color.setHex(0xf3ebe6);
        m.roughness = 0.88;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: 0.42,
          macroVariation: 0.12,
        });
      } else if (matName.includes('stonemonument')) {
        m.map = this.pbr.granite.map;
        m.normalMap = this.pbr.granite.normalMap;
        m.normalScale = new THREE.Vector2(1.1, 1.1);
        m.roughnessMap = this.pbr.granite.roughnessMap;
        m.color.setHex(0xf5f2ec);
        m.roughness = 0.8;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: true,
          groundAOStrength: 0.36,
          macroVariation: 0.14,
        });
      } else if (matName.includes('windowglass')) {
        m.map = this.pbr.windowPane.map;
        m.normalMap = this.pbr.windowPane.normalMap;
        m.normalScale = new THREE.Vector2(0.85, 0.85);
        m.roughnessMap = this.pbr.windowPane.roughnessMap;
        m.color.setHex(0xffffff);
        m.metalness = 0.25;
        m.roughness = 0.14;
        m.envMapIntensity = 1.7;
        this.windowMaterials.push(m);
      } else if (matName.includes('lampglow')) {
        this.lampGlowMaterials.push(m);
      } else if (matName.includes('pondwater')) {
        m.roughness = 0.06;
        m.metalness = 0.25;
        m.envMapIntensity = 2.2;
      } else if (matName.includes('gold')) {
        m.envMapIntensity = 1.85;
      } else {
        // 其余教学楼外墙涂料 / 女儿墙 / 围墙 / 亭台柱
        m.map = this.pbr.plaster.map;
        m.normalMap = this.pbr.plaster.normalMap;
        m.normalScale = new THREE.Vector2(0.75, 0.75);
        m.roughnessMap = this.pbr.plaster.roughnessMap;
        m.roughness = 0.86;
        m.envMapIntensity = 0.82;
        injectWorldDetailShader(m, this.pbr.sharedUniforms, {
          enablePuddles: false,
          groundAOStrength: 0.4,
          macroVariation: 0.12,
        });
      }

      m.needsUpdate = true;
    }
  }

  private pickTileMeters(combinedName: string): number {
    if (combinedName.includes('plaza')) return 3.2;
    if (combinedName.includes('road')) return 4.5;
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
  }
}

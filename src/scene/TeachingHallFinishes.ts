import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { applyWorldBoxUVs, type WorldDetailUniforms } from './ProceduralPBR';

// 主教学楼入口、石像广场和与之交接的两段园路共用同一套砖纹。
const APPROACH_PAVING_OBJECTS = new Set([
  'ground_main_front_plaza',
  'ground_south_garden_center',
  'ground_garden_path_south',
  'ground_garden_path_east',
]);

const TILE_METERS = { paving: 1, terrazzo: 1.7, plaster: 2.4, stone: 1.8 } as const;
type Finish = keyof typeof TILE_METERS;
type SurfaceTextures = { response: THREE.Texture; normal: THREE.Texture };
type FacadeProfile = 'wall' | 'column' | 'entry-column';

// Blender 的噪声节点没有导出为 glTF 底色。只补齐缺色的材质，保留后续烘焙的颜色贴图。
const HALL_BASE_COLORS: Record<string, number> = {
  '教学楼 · 暖米黄外墙': 0xd1bd99,
  '教学楼 · 连廊底板': 0xb3a694,
  '教学楼 · 栏板及挑檐': 0xc8b391,
  '教学楼 · 浅色柱面': 0xd5d0bf,
  '教学楼 · 石材压顶': 0xcec5af,
  '入口 · 灰米色石材': 0xaca9a1,
  '入口 · 台阶收边': 0xb4b1a6,
  '入口 · 底座接缝': 0x716b61,
  '教学楼 · 水磨石地面': 0xaaa293,
  '教学楼 · 深灰绿窗玻璃': 0x26352f,
  '教学楼 · 雾灰窗玻璃': 0x59645e,
  '教学楼 · 灰色屋面': 0x7d7b70,
  Hall_Corridor_Plaster: 0xd2c7ad,
  Hall_Corridor_Wood: 0x896447,
};

export function restoreHallColor(material: THREE.MeshStandardMaterial): void {
  const color = HALL_BASE_COLORS[material.name.replace(/\.\d+$/, '')];
  if (color !== undefined && !material.map && material.color.getHex() === 0xffffff) {
    material.color.setHex(color);
  }
}

interface FinishOptions {
  kind: Finish;
  normalStrength: number;
  tintStrength: number;
  roughScale?: number;
  roughOffset?: number;
  contactHeight?: number;
  contactStrength?: number;
  facade?: FacadeProfile;
}

function specForMaterial(name: string): FinishOptions | undefined {
  if (name.includes('terrazzo') || name.includes('水磨石地面')) {
    return { kind: 'terrazzo', normalStrength: .72, tintStrength: .82 };
  }
  if (name.includes('灰米色石材') || name.includes('台阶收边') || name.includes('石材压顶') || name.includes('底座接缝')) {
    return { kind: 'stone', normalStrength: .87, tintStrength: .80, contactStrength: .12 };
  }
  if (name.includes('glazed_tile') || name.includes('baseboard')) {
    return { kind: 'plaster', normalStrength: .16, tintStrength: .28, roughScale: .28, roughOffset: .15,
      contactHeight: 1.27, contactStrength: .13 };
  }
  if (name.includes('plaster') || name.includes('ceiling') || name.includes('外墙')
    || name.includes('柱面') || name.includes('栏板') || name.includes('廊底板') || name.includes('墙裙')) {
    return { kind: 'plaster', normalStrength: .76, tintStrength: .84,
      contactHeight: name.startsWith('hall_corridor') ? 1.27 : .12, contactStrength: .15 };
  }
  return undefined;
}

/** 向指定教学楼表面附加中性 PBR 细节，沿用实际模型的颜色、顶点和碰撞。 */
export class TeachingHallFinishes {
  private readonly neutralReflection = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  public readonly reflection = {
    active: { value: 0 },
    height: { value: 0 },
    matrix: { value: new THREE.Matrix4() },
    image: { value: this.neutralReflection as THREE.Texture },
  };
  private readonly reflector = new Reflector(new THREE.PlaneGeometry(1, 1), {
    textureWidth: 512,
    textureHeight: 288,
    multisample: 0,
    clipBias: 0.002,
  });
  private readonly inversePlane = new THREE.Matrix4();
  private readonly lastPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastOrientation = new THREE.Quaternion();
  private readonly pavingBounds: THREE.Box3[] = [];
  private readonly applied = new Set<THREE.Material>();
  private readonly pavingMaterials = new Set<THREE.Material>();
  private lastCapture = -Infinity;
  private lastProjectionX = 0;
  private lastProjectionY = 0;
  private wasWet = false;

  private constructor(
    private readonly maps: Record<Finish, SurfaceTextures>,
    private readonly wetness: WorldDetailUniforms['uWetness'],
    private readonly approachBrick?: SurfaceTextures,
    private readonly facadeGrain?: THREE.Texture
  ) {
    this.neutralReflection.needsUpdate = true;
    this.reflector.rotation.x = -Math.PI / 2;
    this.reflector.position.set(-101.75, 0.12, 11);
  }

  /** 从静态文件加载已生成的贴图，避免开场在主线程计算高分辨率材质。 */
  public static async load(wetness: WorldDetailUniforms['uWetness'], anisotropy: number): Promise<TeachingHallFinishes> {
    const loader = new THREE.TextureLoader();
    const kinds = Object.keys(TILE_METERS) as Finish[];
    const loadPair = async (name: string, tileMeters: number): Promise<SurfaceTextures> => {
      const [response, normal] = await Promise.allSettled([
        loader.loadAsync(`/materials/teaching-hall/${name}-surface.webp`),
        loader.loadAsync(`/materials/teaching-hall/${name}-normal.webp`),
      ]);
      if (response.status === 'rejected' || normal.status === 'rejected') {
        if (response.status === 'fulfilled') response.value.dispose();
        if (normal.status === 'fulfilled') normal.value.dispose();
        throw new Error(`未能加载教学楼表面贴图 ${name}`);
      }
      for (const texture of [response.value, normal.value]) {
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.setScalar(1 / tileMeters);
        texture.anisotropy = anisotropy;
      }
      return { response: response.value, normal: normal.value };
    };
    // Poly Haven Brick Pavement 04（CC0），原贴图覆盖 2 米。缺失时回退楼前铺装。
    // https://polyhaven.com/a/brick_pavement_04
    const [results, newBrick, facadeGrain] = await Promise.all([
      Promise.allSettled(kinds.map((kind) => loadPair(kind, TILE_METERS[kind]))),
      loadPair('brick-pavement-04', 2).catch((err: unknown) => {
        console.warn('[TeachingHallFinishes] 楼前铺地继续使用原材质。', err);
        return undefined;
      }),
      // 颗粒采用 Poly Haven Concrete Wall 004（CC0）的中性明暗、法线与粗糙度。
      // https://polyhaven.com/a/concrete_wall_004
      loader.loadAsync('/materials/teaching-hall/facade-grain.webp').catch((err: unknown) => {
        console.warn('[TeachingHallFinishes] 立面继续使用原墙柱材质。', err);
        return undefined;
      }),
    ]);
    if (results.some((result) => result.status === 'rejected')) {
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        result.value.response.dispose();
        result.value.normal.dispose();
      }
      newBrick?.response.dispose();
      newBrick?.normal.dispose();
      facadeGrain?.dispose();
      throw new Error('未能加载教学楼表面贴图');
    }
    if (facadeGrain) {
      facadeGrain.wrapS = facadeGrain.wrapT = THREE.RepeatWrapping;
      facadeGrain.anisotropy = anisotropy;
    }
    const maps = {} as Record<Finish, SurfaceTextures>;
    kinds.forEach((kind, i) => { maps[kind] = (results[i] as PromiseFulfilledResult<SurfaceTextures>).value; });
    return new TeachingHallFinishes(maps, wetness, newBrick, facadeGrain);
  }

  public applyHall(mesh: THREE.Mesh): void {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let needsProjection = false;
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      const spec = specForMaterial(material.name.toLowerCase());
      if (!spec) continue;
      if (material.name.includes('浅色柱面')) {
        spec.facade = mesh.name.startsWith('Hall_Entry_') ? 'entry-column' : 'column';
      } else if (/暖米黄外墙|栏板及挑檐/.test(material.name)) {
        spec.facade = 'wall';
      }
      this.apply(material, spec);
      needsProjection = true;
    }
    if (needsProjection) applyWorldBoxUVs(mesh, 1);
  }

  public applyApproachPaving(mesh: THREE.Mesh): void {
    const name = mesh.name.toLowerCase();
    const approach = APPROACH_PAVING_OBJECTS.has(name);
    if (approach || name.startsWith('road_') || name.includes('_plaza')) {
      this.pavingBounds.push(new THREE.Box3().setFromObject(mesh));
    }
    if (!approach || !(mesh.material instanceof THREE.MeshStandardMaterial)) return;
    // 其他校内广场也引用这份材质，克隆后再替换，以免改到其他区域。
    const material = mesh.material.clone();
    material.color.setHex(0xaca89e);
    this.pavingMaterials.add(material);
    mesh.material = material;
    if (this.approachBrick) {
      // 以同一世界坐标铺贴，广场与步道交接处的砖缝保持连续。
      applyWorldBoxUVs(mesh, 1);
      this.apply(material, { kind: 'paving', normalStrength: .82, tintStrength: 1, roughScale: .76,
        roughOffset: .10 }, this.approachBrick);
    } else {
      this.apply(material, { kind: 'paving', normalStrength: 1, tintStrength: .54 });
    }
  }

  private apply(material: THREE.MeshStandardMaterial, options: FinishOptions, plazaBrick?: SurfaceTextures): void {
    if (this.applied.has(material)) return;
    this.applied.add(material);
    const maps = plazaBrick ?? this.maps[options.kind];
    const wetPaving = options.kind === 'paving';
    const floorFinish = wetPaving || options.kind === 'terrazzo';
    const entryDetail = !floorFinish && /^(教学楼|入口) · /.test(material.name);
    const facade = this.facadeGrain ? options.facade : undefined;
    material.roughnessMap = maps.response;
    material.normalMap = maps.normal;
    material.normalScale.setScalar(options.normalStrength);
    const settings = { value: new THREE.Vector4(options.roughScale ?? 1, options.roughOffset ?? 0,
      options.tintStrength, wetPaving ? 1 : 0) };
    const contact = { value: new THREE.Vector2(options.contactHeight ?? .12, options.contactStrength ?? 0) };
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uFinish = settings;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec4 uFinish;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec3 finishSample = texture2D(roughnessMap, vRoughnessMapUv).rgb;
          float tintStrength = uFinish.z;
          ${entryDetail ? `
            float entryWeight = (1.0 - smoothstep(8.0, 16.0, abs(vFinishPosition.x + 101.75)))
              * smoothstep(-2.4, -0.9, vFinishPosition.z)
              * (1.0 - smoothstep(2.7, 4.5, vFinishPosition.y));
            tintStrength += 0.51 * entryWeight;` : ''}
          float finishTint = mix(1.0, 0.45 + 1.10 * finishSample.r, tintStrength);
          diffuseColor.rgb *= finishTint;`)
        .replace('#include <roughnessmap_fragment>', `
          float roughnessFactor = clamp(finishSample.g * uFinish.x + uFinish.y, 0.065, 1.0);`);
      if (plazaBrick) {
        // 园路使用独立的砖缝与底色，避免叠上广场方砖的接缝。
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '');
      }
      if (floorFinish) {
        shader.uniforms.uFinishWetness = this.wetness;
        shader.uniforms.uFinishReflection = this.reflection.image;
        shader.uniforms.uFinishReflectionMatrix = this.reflection.matrix;
        shader.uniforms.uFinishReflectionActive = this.reflection.active;
        shader.uniforms.uFinishReflectionHeight = this.reflection.height;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>
            varying vec4 vFinishProject;
            varying vec3 vFinishPosition;
            varying float vFinishUp;
            uniform mat4 uFinishReflectionMatrix;`)
          .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
            vec4 finishWorld = modelMatrix * vec4(transformed, 1.0);
            vFinishPosition = finishWorld.xyz;
            vFinishUp = normalize(mat3(modelMatrix) * objectNormal).y;
            vFinishProject = uFinishReflectionMatrix * finishWorld;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
             varying vec4 vFinishProject;
             varying vec3 vFinishPosition;
             varying float vFinishUp;
             uniform float uFinishWetness;
             uniform sampler2D uFinishReflection;
             uniform float uFinishReflectionActive;
             uniform float uFinishReflectionHeight;`)
          .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
             vec2 floorXZ = vFinishPosition.xz;
             float spread = 0.5 + 0.2 * sin(floorXZ.x * 1.28 + floorXZ.y * 0.57)
               + 0.16 * sin(floorXZ.y * 1.94 - floorXZ.x * 0.63)
               + 0.13 * sin(floorXZ.x * 3.8 + floorXZ.y * 2.73);
             float wetFilm = uFinishWetness * uFinish.w * finishSample.b
               * smoothstep(0.29, 0.76, spread + (0.68 - finishSample.g) * 1.38);
             roughnessFactor = mix(roughnessFactor, 0.085 + finishSample.g * 0.24, wetFilm * 0.96);`)
          .replace('#include <opaque_fragment>', `#include <opaque_fragment>
             if (uFinishReflectionActive > 0.5 && vFinishProject.w > 0.0
                 && vFinishUp > 0.94 && abs(vFinishPosition.y - uFinishReflectionHeight) < 0.025) {
               vec2 sampleUV = vFinishProject.xy / vFinishProject.w;
               vec2 border = min(sampleUV, 1.0 - sampleUV);
               float edge = smoothstep(0.006, 0.06, min(border.x, border.y));
               if (edge > 0.0) {
                 float grazing = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
                 float fresnel = 0.06 + pow(grazing, 3.0) * 0.85;
                 float weight = mix(0.49, wetFilm * 0.89, uFinish.w) * fresnel * edge;
                 vec2 ripple = vec2(finishSample.r - 0.5, finishSample.g - 0.5) * 0.020;
                 vec3 reflected = texture2D(uFinishReflection, sampleUV + ripple).rgb;
                 gl_FragColor.rgb += reflected * weight;
               }
             }`);
      } else {
        shader.uniforms.uFinishContact = contact;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vFinishPosition;')
          .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
            vFinishPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec2 uFinishContact;\nvarying vec3 vFinishPosition;')
          .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
            float nearSkirting = 1.0 - smoothstep(0.015, 0.44,
              max(0.0, vFinishPosition.y - uFinishContact.x) + (finishSample.r - 0.5) * 0.16);
            reflectedLight.indirectDiffuse *= 1.0 - nearSkirting * uFinishContact.y;`);
        if (entryDetail) {
          // 立面材质为整栋楼共用。按入口的世界坐标范围加强墙柱与台阶表面，边缘渐隐。
          shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
            #include <normal_fragment_maps>
            normal = normalize(mix(nonPerturbedNormal, normal, 1.0 + 0.73 * entryWeight));`);
        }
        if (facade && this.facadeGrain) this.applyFacadeGrain(shader, facade, this.facadeGrain);
      }
    };
    const program = facade ?? (plazaBrick ? 'front-plaza' : floorFinish ? 'floor' : entryDetail ? 'entry' : 'plain-wall');
    material.customProgramCacheKey = () => `teaching-hall-finish-${program}`;
    material.needsUpdate = true;
  }

  /** 在正面竖向表面叠加接缝和中性颗粒，凹槽只改变受光与粗糙度。 */
  private applyFacadeGrain(
    shader: Parameters<THREE.Material['onBeforeCompile']>[0],
    profile: FacadeProfile,
    grain: THREE.Texture
  ): void {
    const wall = profile === 'wall';
    const joints = wall ? `
      vec2 courses = facadeUV / vec2(0.76, 0.29) + vec2(0.21, 0.31);
      float row = floor(courses.y);
      courses.x += 0.5 * mod(row, 2.0);
      vec2 jointDistance = (fract(courses + 0.5) - 0.5) * vec2(0.76, 0.29);
      float panelTone = (fract(sin(dot(floor(courses), vec2(14.29, 41.73))) * 8793.4) - 0.5) * 0.045;
    ` : `
      float aboveBase = ${profile === 'entry-column' ? 'facadeUV.y - 1.43' : 'mod(facadeUV.y, 3.54) - 0.39'};
      float belowHead = aboveBase - ${profile === 'entry-column' ? '1.73' : '2.87'};
      vec2 jointDistance = vec2(1.0, abs(aboveBase) < abs(belowHead) ? aboveBase : belowHead);
      float panelTone = 0.0;
    `;
    shader.uniforms.uFacadeGrain = { value: grain };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFacadeNormal;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
         vFacadeNormal = inverseTransformDirection(transformedNormal, viewMatrix);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFacadeNormal;\nuniform sampler2D uFacadeGrain;')
      .replace('#include <alphamap_fragment>', `
        #include <alphamap_fragment>
        vec3 facadeNormal = normalize(vFacadeNormal);
        float facadeWeight = smoothstep(-6.9, -4.1, vFinishPosition.z)
          * (1.0 - smoothstep(0.25, 0.64, abs(facadeNormal.y)))
          * smoothstep(-0.65, -0.12, facadeNormal.z);
        vec2 facadeUV = vec2(abs(facadeNormal.x) > abs(facadeNormal.z) ? vFinishPosition.z : vFinishPosition.x,
          vFinishPosition.y);
        // 原扫描范围为 2 米，导出的墙柱 UV 一单位对应一米。
        vec4 facadeSample = texture2D(uFacadeGrain, vNormalMapUv * 1.2);
        ${joints}
        // 用像素覆盖率衰减远处的窄灰缝，避免斜看时出现明显闪烁。
        vec2 edge = abs(jointDistance) + 0.006 * (facadeSample.r - 0.5);
        vec2 pixel = fwidth(facadeUV);
        vec2 visible = min(vec2(1.0), 0.016 / max(pixel, vec2(0.001)));
        vec2 grout = (1.0 - smoothstep(vec2(0.003), vec2(0.010) + pixel * 0.28, edge)) * visible;
        float seam = max(grout.x, grout.y);
        vec2 bevel = smoothstep(vec2(0.002), vec2(0.007), edge)
          * (1.0 - smoothstep(vec2(0.007), vec2(0.018) + pixel * 0.25, edge)) * visible;
        vec2 seamNormal = -sign(jointDistance) * bevel * ${wall ? '0.47' : '0.33'};
        float facadeTint = 1.0 + (facadeSample.r - 0.5) * ${wall ? '0.99' : '0.84'}
          + panelTone - seam * ${wall ? '0.34' : '0.28'};
        diffuseColor.rgb *= mix(1.0, facadeTint / finishTint, facadeWeight * 0.94);`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.61 + facadeSample.a * 0.27 + seam * 0.08, facadeWeight * 0.79);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec2 grainSlope = (facadeSample.gb * 2.0 - 1.0) * ${wall ? '0.90' : '0.76'};
        vec3 stoneNormal = normalize(tbn * vec3(grainSlope + seamNormal, 1.0));
        normal = normalize(mix(normal, stoneNormal, facadeWeight * 0.83));`);
  }

  /** 一次只采样当前楼板，最多每秒十次。静止的日间画面复用上次采样。 */
  public updateReflection(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    indoorFloors: readonly THREE.Box3[]
  ): void {
    const { x, y, z } = camera.position;
    const nearby = (floor: THREE.Box3, margin: number) => x >= floor.min.x - margin && x <= floor.max.x + margin
      && z >= floor.min.z - margin && z <= floor.max.z + margin;
    const indoor = indoorFloors.find((floor) => nearby(floor, 0.18) && y > floor.max.y);
    const wet = this.wetness.value > 0;
    const floor = indoor ?? (wet ? this.pavingBounds.find((box) => nearby(box, 4)) : undefined);
    if (!floor || y <= floor.max.y + .01 || y > floor.max.y + 4.8) {
      this.reflection.active.value = 0;
      return;
    }

    const valid = this.reflection.active.value > 0.5 && this.reflection.height.value === floor.max.y
      && this.wasWet === wet;
    const graphics = camera.projectionMatrix.elements;
    const sameView = camera.position.distanceToSquared(this.lastPosition) < .0016
      && Math.abs(camera.quaternion.dot(this.lastOrientation)) > .99996
      && graphics[0] === this.lastProjectionX && graphics[5] === this.lastProjectionY;
    const now = performance.now();
    if (valid && (now - this.lastCapture < 100 || (sameView && (!wet || now - this.lastCapture < 450)))) return;

    this.lastCapture = now;
    this.lastPosition.copy(camera.position);
    this.lastOrientation.copy(camera.quaternion);
    this.lastProjectionX = graphics[0];
    this.lastProjectionY = graphics[5];
    this.wasWet = wet;
    this.reflector.position.y = floor.max.y;
    this.reflector.updateMatrixWorld(true);
    camera.updateWorldMatrix(true, false);
    const renderTarget = this.reflector.getRenderTarget();
    this.reflection.active.value = 0;
    this.reflection.image.value = this.neutralReflection;
    const redrawShadows = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.needsUpdate = false;
    try {
      // Reflector 的回调只读取前三个参数，直接更新离屏贴图即可。
      const capture = this.reflector.onBeforeRender as (
        renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera
      ) => void;
      capture.call(this.reflector, renderer, scene, camera);
    } finally {
      renderer.shadowMap.needsUpdate = redrawShadows;
    }
    const reflectorMaterial = this.reflector.material as THREE.ShaderMaterial;
    this.inversePlane.copy(this.reflector.matrixWorld).invert();
    this.reflection.matrix.value.copy(reflectorMaterial.uniforms.textureMatrix.value).multiply(this.inversePlane);
    this.reflection.image.value = renderTarget.texture;
    this.reflection.height.value = floor.max.y;
    this.reflection.active.value = 1;
  }

  public dispose(): void {
    for (const map of Object.values(this.maps)) {
      map.response.dispose();
      map.normal.dispose();
    }
    this.approachBrick?.response.dispose();
    this.approachBrick?.normal.dispose();
    this.facadeGrain?.dispose();
    for (const material of this.pavingMaterials) material.dispose();
    this.reflector.dispose();
    this.reflector.geometry.dispose();
    this.neutralReflection.dispose();
  }
}

import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { applyWorldBoxUVs, type WorldDetailUniforms } from './ProceduralPBR';

const PAVING_OBJECTS = new Set([
  'ground_main_front_plaza',
  'ground_south_garden_center',
  'ground_garden_path_south',
  'ground_garden_path_east',
]);

const TILE_METERS = { paving: 1, terrazzo: 1.7, plaster: 2.4, stone: 1.8 } as const;
type Finish = keyof typeof TILE_METERS;
type SurfaceTextures = { response: THREE.Texture; normal: THREE.Texture };

interface FinishOptions {
  kind: Finish;
  normalStrength: number;
  tintStrength: number;
  roughScale?: number;
  roughOffset?: number;
  contactHeight?: number;
  contactStrength?: number;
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
  private readonly reflection = {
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
    private readonly wetness: WorldDetailUniforms['uWetness']
  ) {
    this.neutralReflection.needsUpdate = true;
    this.reflector.rotation.x = -Math.PI / 2;
    this.reflector.position.set(-101.75, 0.12, 11);
  }

  /** 从静态文件加载已生成的贴图，避免开场在主线程计算高分辨率材质。 */
  public static async load(wetness: WorldDetailUniforms['uWetness'], anisotropy: number): Promise<TeachingHallFinishes> {
    const loader = new THREE.TextureLoader();
    const kinds = Object.keys(TILE_METERS) as Finish[];
    const results = await Promise.allSettled(kinds.flatMap((kind) => [
      loader.loadAsync(`/materials/teaching-hall/${kind}-surface.webp`),
      loader.loadAsync(`/materials/teaching-hall/${kind}-normal.webp`),
    ]));
    if (results.some((result) => result.status === 'rejected')) {
      for (const result of results) if (result.status === 'fulfilled') result.value.dispose();
      throw new Error('未能加载教学楼表面贴图');
    }
    const textures = results.map((result) => (result as PromiseFulfilledResult<THREE.Texture>).value);
    const maps = {} as Record<Finish, SurfaceTextures>;
    kinds.forEach((kind, i) => {
      const response = textures[i * 2];
      const normal = textures[i * 2 + 1];
      for (const texture of [response, normal]) {
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.setScalar(1 / TILE_METERS[kind]);
        texture.anisotropy = anisotropy;
      }
      maps[kind] = { response, normal };
    });
    return new TeachingHallFinishes(maps, wetness);
  }

  public applyHall(mesh: THREE.Mesh): void {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let needsProjection = false;
    for (const material of materials) {
      if (!(material instanceof THREE.MeshStandardMaterial)) continue;
      const spec = specForMaterial(material.name.toLowerCase());
      if (!spec) continue;
      this.apply(material, spec);
      needsProjection = true;
    }
    if (needsProjection) applyWorldBoxUVs(mesh, 1);
  }

  public applyApproachPaving(mesh: THREE.Mesh): void {
    if (!PAVING_OBJECTS.has(mesh.name.toLowerCase())
      || !(mesh.material instanceof THREE.MeshStandardMaterial)) return;
    // 广场的原底色与砖块排布继续沿用，给这片铺地单独分配反光参数。
    const material = mesh.material.clone();
    this.pavingMaterials.add(material);
    mesh.material = material;
    this.apply(material, { kind: 'paving', normalStrength: 1, tintStrength: .54 });
    this.pavingBounds.push(new THREE.Box3().setFromObject(mesh));
  }

  private apply(material: THREE.MeshStandardMaterial, options: FinishOptions): void {
    if (this.applied.has(material)) return;
    this.applied.add(material);
    const maps = this.maps[options.kind];
    const wetPaving = options.kind === 'paving';
    const floorFinish = wetPaving || options.kind === 'terrazzo';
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
          diffuseColor.rgb *= mix(1.0, 0.45 + 1.10 * finishSample.r, uFinish.z);`)
        .replace('#include <roughnessmap_fragment>', `
          float roughnessFactor = clamp(finishSample.g * uFinish.x + uFinish.y, 0.065, 1.0);`);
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
          .replace('#include <common>', '#include <common>\nvarying float vFinishAltitude;')
          .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
            vFinishAltitude = (modelMatrix * vec4(transformed, 1.0)).y;`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec2 uFinishContact;\nvarying float vFinishAltitude;')
          .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
            float nearSkirting = 1.0 - smoothstep(0.015, 0.44,
              max(0.0, vFinishAltitude - uFinishContact.x) + (finishSample.r - 0.5) * 0.16);
            reflectedLight.indirectDiffuse *= 1.0 - nearSkirting * uFinishContact.y;`);
      }
    };
    material.customProgramCacheKey = () => floorFinish ? 'teaching-hall-floor-finish' : 'teaching-hall-wall-finish';
    material.needsUpdate = true;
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
    for (const material of this.pavingMaterials) material.dispose();
    this.reflector.dispose();
    this.reflector.geometry.dispose();
    this.neutralReflection.dispose();
  }
}

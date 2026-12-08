import * as THREE from 'three';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface WorldDetailUniforms {
  uWetness: { value: number };
  uTime: { value: number };
}

function hash2(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileableNoise(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq;
  const y = v * freq;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const ix0 = ((x0 % freq) + freq) % freq;
  const iy0 = ((y0 % freq) + freq) % freq;
  const ix1 = (ix0 + 1) % freq;
  const iy1 = (iy0 + 1) % freq;

  const a = hash2(ix0, iy0, seed);
  const b = hash2(ix1, iy0, seed);
  const c = hash2(ix0, iy1, seed);
  const d = hash2(ix1, iy1, seed);

  return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
}

function tileableFbm(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += tileableNoise(u, v, freq, seed + i * 19) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function heightFieldToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  anisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  const at = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = at(x - 1, y - 1);
      const t = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const l = at(x - 1, y);
      const r = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const b = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      img.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      img.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      img.data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  anisotropy: number,
  repeat = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = anisotropy;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * 为未展开 UV 的网格按世界空间三平面盒式投影生成 1 UV = tileMeters 米的规范 UV
 */
export function applyWorldBoxUVs(mesh: THREE.Mesh, tileMeters = 1.0): void {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return;

  mesh.updateWorldMatrix(true, false);
  const worldMat = mesh.matrixWorld;
  const normalMat = new THREE.Matrix3().getNormalMatrix(worldMat);

  if (!geom.getAttribute('normal')) {
    geom.computeVertexNormals();
  }
  const normAttr = geom.getAttribute('normal');

  const uvs = new Float32Array(posAttr.count * 2);
  const vPos = new THREE.Vector3();
  const vNorm = new THREE.Vector3();
  const invTile = 1 / tileMeters;

  for (let i = 0; i < posAttr.count; i++) {
    vPos.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    vNorm.fromBufferAttribute(normAttr, i).applyMatrix3(normalMat).normalize();

    const ax = Math.abs(vNorm.x);
    const ay = Math.abs(vNorm.y);
    const az = Math.abs(vNorm.z);

    let u: number;
    let v: number;
    if (ay >= ax && ay >= az) {
      u = vPos.x * invTile;
      v = vPos.z * invTile;
    } else if (ax >= ay && ax >= az) {
      u = vPos.z * invTile;
      v = vPos.y * invTile;
    } else {
      u = vPos.x * invTile;
      v = vPos.y * invTile;
    }
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * 参考 Saltline 的世界空间材质细节增强着色器：
 * - 500 米大尺度宏观色差与脏迹变化（消除瓷砖重复感）
 * - 建筑底部 1.15m 接地环境遮蔽暗带（消除悬浮积木感）
 * - 黑夜雨天水平地面/广场真实积水反光与湿润变暗效果
 */
export function injectWorldDetailShader(
  material: THREE.MeshStandardMaterial,
  sharedUniforms: WorldDetailUniforms,
  options: {
    enablePuddles?: boolean;
    groundAOStrength?: number;
    macroVariation?: number;
  } = {}
): void {
  const enablePuddles = options.enablePuddles ?? false;
  const groundAOStrength = options.groundAOStrength ?? 0.34;
  const macroVariation = options.macroVariation ?? 0.14;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = sharedUniforms.uWetness;
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uGroundAO = { value: groundAOStrength };
    shader.uniforms.uMacroVar = { value: macroVariation };
    shader.uniforms.uEnablePuddles = { value: enablePuddles ? 1.0 : 0.0 };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vCampusWorldPos;
         varying vec3 vCampusWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vec4 campusWp = vec4(transformed, 1.0);
         #ifdef USE_INSTANCING
           campusWp = instanceMatrix * campusWp;
         #endif
         campusWp = modelMatrix * campusWp;
         vCampusWorldPos = campusWp.xyz;
         vec3 campusWn = objectNormal;
         #ifdef USE_INSTANCING
           campusWn = mat3(instanceMatrix) * campusWn;
         #endif
         vCampusWorldNormal = normalize(mat3(modelMatrix) * campusWn);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vCampusWorldPos;
         varying vec3 vCampusWorldNormal;
         uniform float uWetness;
         uniform float uTime;
         uniform float uGroundAO;
         uniform float uMacroVar;
         uniform float uEnablePuddles;

         float cHash(vec2 p) {
           return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
         }
         float cNoise(vec2 p) {
           vec2 i = floor(p);
           vec2 f = fract(p);
           f = f * f * (3.0 - 2.0 * f);
           return mix(
             mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x),
             mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x),
             f.y
           );
         }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float macroN1 = cNoise(vCampusWorldPos.xz * 0.045);
         float macroN2 = cNoise(vCampusWorldPos.xz * 0.19 + vec2(17.3, 9.1));
         float macroCombined = (macroN1 * 0.65 + macroN2 * 0.35) - 0.5;
         diffuseColor.rgb *= (1.0 + macroCombined * uMacroVar * 2.0);

         float upFacing = smoothstep(0.35, 0.85, vCampusWorldNormal.y);
         float lowBand = smoothstep(1.15, 0.0, vCampusWorldPos.y) * (1.0 - upFacing);
         diffuseColor.rgb *= (1.0 - lowBand * uGroundAO);

         float wetDarken = uWetness * (upFacing * 0.32 + lowBand * 0.28);
         diffuseColor.rgb *= (1.0 - wetDarken);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         if (uEnablePuddles > 0.5 && uWetness > 0.01) {
           float upMask = smoothstep(0.65, 0.95, vCampusWorldNormal.y);
           float pN1 = cNoise(vCampusWorldPos.xz * 0.085);
           float pN2 = cNoise(vCampusWorldPos.xz * 0.24 + vec2(5.2, 11.8));
           float puddleMask = smoothstep(0.52, 0.68, pN1 * 0.7 + pN2 * 0.3) * upMask * uWetness;
           roughnessFactor = mix(roughnessFactor, roughnessFactor * 0.52, upMask * uWetness);
           roughnessFactor = mix(roughnessFactor, 0.06, puddleMask);
         }`
      );
  };

  // 材质差异已由各自的 uniform 保存，同一段 GLSL 可复用编译结果。
  material.customProgramCacheKey = () => 'campus-world-detail';
}

/**
 * 程序化校园全套 PBR 纹理库（Albedo + Normal + Roughness + Alpha Foliage/Grass + 书法铭文与校旗）
 */
export class ProceduralPBR {
  public readonly anisotropy: number;
  public readonly sharedUniforms: WorldDetailUniforms = {
    uWetness: { value: 0.0 },
    uTime: { value: 0.0 },
  };

  public readonly plazaPavers: PBRTextureSet;
  public readonly asphalt: PBRTextureSet;
  public readonly grass: PBRTextureSet;
  public readonly turf: PBRTextureSet;
  public readonly track: PBRTextureSet;
  public readonly plaster: PBRTextureSet;
  public readonly brick: PBRTextureSet;
  public readonly granite: PBRTextureSet;
  public readonly windowPane: PBRTextureSet;
  public readonly bark: PBRTextureSet;
  public readonly leafClusterMap: THREE.CanvasTexture;
  public readonly grassTuftMap: THREE.CanvasTexture;
  public readonly mottoPlaqueMap: THREE.CanvasTexture;
  public readonly gateSignMap: THREE.CanvasTexture;
  public readonly mainBannerMap: THREE.CanvasTexture;
  public readonly flagMap: THREE.CanvasTexture;

  private readonly disposables: THREE.Texture[] = [];

  constructor(renderer: THREE.WebGLRenderer) {
    this.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    this.plazaPavers = this.buildPlazaPavers(512);
    this.asphalt = this.buildAsphalt(512);
    this.grass = this.buildGrass(512);
    this.turf = this.buildFootballTurf(512);
    this.track = this.buildRunningTrack(512);
    this.plaster = this.buildArchitecturalPlaster(512);
    this.brick = this.buildRedBrick(512);
    this.granite = this.buildGranite(512);
    this.windowPane = this.buildWindowFacade(512);
    this.bark = this.buildTreeBark(512);
    this.leafClusterMap = this.buildLeafClusterAtlas(512);
    this.grassTuftMap = this.buildGrassTuftTexture(256);
    this.mottoPlaqueMap = this.buildMottoPlaqueTexture();
    this.gateSignMap = this.buildGateSignTexture();
    this.mainBannerMap = this.buildMainBannerTexture();
    this.flagMap = this.buildFlagTexture();
  }

  private trackSet(set: PBRTextureSet): PBRTextureSet {
    this.disposables.push(set.map, set.normalMap, set.roughnessMap);
    return set;
  }

  /** 1. 校园广场花岗岩铺装地砖（暖灰自然石材，清晰砖缝与微粗糙度） */
  private buildPlazaPavers(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    const tiles = 4;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      const ty = Math.floor(v * tiles);
      const fy = (v * tiles) % 1;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const uShift = (u + (ty % 2) * (0.5 / tiles)) % 1;
        const tx = Math.floor(uShift * tiles);
        const fx = (uShift * tiles) % 1;

        const jointX = Math.min(fx, 1 - fx);
        const jointY = Math.min(fy, 1 - fy);
        const minEdge = Math.min(jointX, jointY);
        const isJoint = minEdge < 0.026;
        const bevel = Math.min(1, Math.max(0, (minEdge - 0.024) / 0.035));

        const tileTone = (hash2(tx, ty, 11) - 0.5) * 20;
        const grain = (tileableFbm(u, v, 32, 4, 21) - 0.5) * 24;
        const speck = (hash2(x, y, 33) - 0.5) * 12;

        let r: number;
        let g: number;
        let b: number;
        let rough: number;
        let h: number;

        if (isJoint) {
          r = 98 + grain * 0.4;
          g = 95 + grain * 0.4;
          b = 90 + grain * 0.4;
          rough = 242;
          h = 0.12;
        } else {
          r = 188 + tileTone + grain + speck;
          g = 183 + tileTone + grain + speck;
          b = 173 + tileTone + grain + speck;
          rough = 176 + tileTone * 0.8 + grain * 1.2;
          h = 0.72 + bevel * 0.22 + (grain / 255) * 0.4;
        }

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(0, Math.min(255, r));
        cImg.data[idx + 1] = Math.max(0, Math.min(255, g));
        cImg.data[idx + 2] = Math.max(0, Math.min(255, b));
        cImg.data[idx + 3] = 255;

        const rv = Math.max(115, Math.min(250, rough));
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = h;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 2.3, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 2. 校园柏油沥青路面 */
  private buildAsphalt(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const patch = tileableFbm(u, v, 6, 4, 41);
        const grit = tileableFbm(u, v, 48, 3, 52);
        const pebble = hash2(x, y, 67);
        const base = 68 + patch * 24 + (grit - 0.5) * 28 + (pebble > 0.88 ? 22 : (pebble - 0.5) * 14);

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(0, Math.min(255, base));
        cImg.data[idx + 1] = Math.max(0, Math.min(255, base + 2));
        cImg.data[idx + 2] = Math.max(0, Math.min(255, base + 4));
        cImg.data[idx + 3] = 255;

        const rv = Math.max(120, Math.min(245, 200 + (0.5 - patch) * 55 + (0.5 - grit) * 35));
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = grit * 0.65 + pebble * 0.35;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 2.0, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 3. 自然校园草坪 */
  private buildGrass(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const clump = tileableFbm(u, v, 8, 4, 83);
        const blade = tileableFbm(u, v, 54, 3, 97);
        const micro = hash2(x, y, 103);

        // 草坪底色使用较柔和的深浅变化，让近处的明暗主要来自立体草叶。
        const dryMix = Math.max(0, Math.min(1, (clump - 0.54) * 1.8));
        const r = 50 + clump * 22 + blade * 8 + dryMix * 16 + (micro - 0.5) * 5;
        const g = 75 + clump * 29 + blade * 12 - dryMix * 4 + (micro - 0.5) * 6;
        const b = 41 + clump * 13 + blade * 5 + dryMix * 5 + (micro - 0.5) * 4;

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(0, Math.min(255, r));
        cImg.data[idx + 1] = Math.max(0, Math.min(255, g));
        cImg.data[idx + 2] = Math.max(0, Math.min(255, b));
        cImg.data[idx + 3] = 255;

        const rv = Math.max(180, Math.min(250, 224 + (0.5 - blade) * 28));
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = blade * 0.7 + micro * 0.3;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 0.72, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 4. 操场人工草坪（深浅草带 + 草丝） */
  private buildFootballTurf(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      const stripe = Math.floor(v * 2) % 2 === 0 ? 1.06 : 0.94;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const fine = tileableFbm(u, v, 48, 3, 121);
        const micro = hash2(x, y, 131);
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.min(255, (56 + fine * 22 + micro * 10) * stripe);
        cImg.data[idx + 1] = Math.min(255, (124 + fine * 32 + micro * 14) * stripe);
        cImg.data[idx + 2] = Math.min(255, (58 + fine * 18 + micro * 8) * stripe);
        cImg.data[idx + 3] = 255;

        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = 225;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = fine * 0.65 + micro * 0.35;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 1.8, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 5. 塑胶跑道颗粒质感 */
  private buildRunningTrack(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const crumb = hash2(x, y, 151);
        const wear = tileableFbm(u, v, 10, 3, 163);
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.min(255, 164 + wear * 24 + (crumb - 0.5) * 28);
        cImg.data[idx + 1] = Math.min(255, 66 + wear * 16 + (crumb - 0.5) * 18);
        cImg.data[idx + 2] = Math.min(255, 52 + wear * 14 + (crumb - 0.5) * 14);
        cImg.data[idx + 3] = 255;

        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = 212 + Math.round((crumb - 0.5) * 25);
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = crumb * 0.7 + wear * 0.3;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 2.0, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 6. 建筑外墙真石漆/涂料分缝质感 */
  private buildArchitecturalPlaster(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      const seamY = (v * 2) % 1;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const seamX = (u * 2) % 1;
        const isSeam = seamX < 0.012 || seamY < 0.012;

        const plasterN = tileableFbm(u, v, 16, 4, 211);
        const streak = tileableFbm(u * 3.0, v * 0.4, 8, 3, 223);
        const fine = (hash2(x, y, 229) - 0.5) * 10;

        let val = 236 + (plasterN - 0.5) * 24 - Math.max(0, streak - 0.58) * 28 + fine;
        let h = 0.7 + plasterN * 0.25;
        if (isSeam) {
          val -= 36;
          h = 0.22;
        }

        const idx = (y * size + x) * 4;
        const clamped = Math.max(120, Math.min(255, val));
        cImg.data[idx] = clamped;
        cImg.data[idx + 1] = clamped;
        cImg.data[idx + 2] = Math.max(115, clamped - 3);
        cImg.data[idx + 3] = 255;

        const rv = isSeam ? 245 : Math.max(165, Math.min(240, 206 + (0.5 - plasterN) * 34));
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = h;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 1.5, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 7. 经典校园红砖外墙（交错红砖 + 水泥灰缝） */
  private buildRedBrick(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    const rows = 12;
    const cols = 6;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      const ry = Math.floor(v * rows);
      const fy = (v * rows) % 1;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const uOff = (u + (ry % 2) * (0.5 / cols)) % 1;
        const cx = Math.floor(uOff * cols);
        const fx = (uOff * cols) % 1;

        const isMortar = fx < 0.045 || fy < 0.11;
        const brickRnd = hash2(cx, ry, 307);
        const grit = tileableFbm(u, v, 32, 3, 313);

        let r: number;
        let g: number;
        let b: number;
        let rough: number;
        let h: number;

        if (isMortar) {
          r = 165 + (grit - 0.5) * 20;
          g = 160 + (grit - 0.5) * 20;
          b = 152 + (grit - 0.5) * 20;
          rough = 242;
          h = 0.15;
        } else {
          r = 154 + brickRnd * 38 + (grit - 0.5) * 22;
          g = 76 + brickRnd * 22 + (grit - 0.5) * 14;
          b = 62 + brickRnd * 18 + (grit - 0.5) * 12;
          rough = 205 + (0.5 - grit) * 30;
          h = 0.78 + grit * 0.2;
        }

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(0, Math.min(255, r));
        cImg.data[idx + 1] = Math.max(0, Math.min(255, g));
        cImg.data[idx + 2] = Math.max(0, Math.min(255, b));
        cImg.data[idx + 3] = 255;
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rough;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = h;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 2.5, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 8. 天然麻面花岗岩 */
  private buildGranite(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const vein = tileableFbm(u, v, 8, 4, 401);
        const speck = hash2(x, y, 419);
        const darkMineral = speck < 0.16 ? -48 : speck > 0.88 ? 24 : 0;
        const base = 188 + (vein - 0.5) * 34 + darkMineral;

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(50, Math.min(255, base + 4));
        cImg.data[idx + 1] = Math.max(50, Math.min(255, base + 1));
        cImg.data[idx + 2] = Math.max(50, Math.min(255, base - 4));
        cImg.data[idx + 3] = 255;

        const rv = Math.max(120, Math.min(245, 190 + (0.5 - vein) * 45));
        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = rv;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = vein * 0.75 + speck * 0.25;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 2.2, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 9. 教学楼多格断桥铝窗户与室内百叶窗 */
  private buildWindowFacade(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const heights = new Float32Array(size * size);

    const grad = cCtx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#1e354d');
    grad.addColorStop(0.5, '#2b4a68');
    grad.addColorStop(1, '#182b3e');
    cCtx.fillStyle = grad;
    cCtx.fillRect(0, 0, size, size);

    cCtx.fillStyle = 'rgba(220, 232, 245, 0.08)';
    for (let y = 16; y < size * 0.55; y += 14) {
      cCtx.fillRect(0, y, size, 5);
    }

    rCtx.fillStyle = 'rgb(28, 28, 28)';
    rCtx.fillRect(0, 0, size, size);

    const drawFrame = (x: number, y: number, w: number, h: number): void => {
      cCtx.fillStyle = '#333b44';
      cCtx.fillRect(x, y, w, h);
      rCtx.fillStyle = 'rgb(145, 145, 145)';
      rCtx.fillRect(x, y, w, h);
    };
    const border = 22;
    drawFrame(0, 0, size, border);
    drawFrame(0, size - border, size, border);
    drawFrame(0, 0, border, size);
    drawFrame(size - border, 0, border, size);
    drawFrame(size / 2 - 9, 0, 18, size);
    drawFrame(0, size * 0.34, size, 14);

    const rData = rCtx.getImageData(0, 0, size, size).data;
    for (let i = 0; i < size * size; i++) {
      heights[i] = rData[i * 4] > 80 ? 0.9 : 0.2;
    }

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 1.8, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 10. 纵向沟壑树皮纹理 */
  private buildTreeBark(size: number): PBRTextureSet {
    const colorCanvas = document.createElement('canvas');
    const roughCanvas = document.createElement('canvas');
    colorCanvas.width = roughCanvas.width = size;
    colorCanvas.height = roughCanvas.height = size;
    const cCtx = colorCanvas.getContext('2d')!;
    const rCtx = roughCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const ridge = tileableFbm(u * 2.4, v * 0.45, 12, 4, 503);
        const furrow = Math.pow(ridge, 1.55);
        const moss = Math.max(0, tileableFbm(u, v, 6, 3, 521) - 0.65) * 1.4;

        const r = 62 + furrow * 52 - moss * 14;
        const g = 46 + furrow * 38 + moss * 22;
        const b = 34 + furrow * 24 - moss * 8;

        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.max(0, Math.min(255, r));
        cImg.data[idx + 1] = Math.max(0, Math.min(255, g));
        cImg.data[idx + 2] = Math.max(0, Math.min(255, b));
        cImg.data[idx + 3] = 255;

        rImg.data[idx] = rImg.data[idx + 1] = rImg.data[idx + 2] = 235;
        rImg.data[idx + 3] = 255;
        heights[y * size + x] = furrow;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    return this.trackSet({
      map: finalizeTexture(colorCanvas, true, this.anisotropy),
      normalMap: heightFieldToNormalTexture(heights, size, 3.0, this.anisotropy),
      roughnessMap: finalizeTexture(roughCanvas, false, this.anisotropy),
    });
  }

  /** 11. 高精度带 Alpha 镂空枝叶簇贴图 */
  private buildLeafClusterAtlas(size: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    const cy = size * 0.5;

    ctx.strokeStyle = '#4a3828';
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + 0.3;
      const len = size * (0.24 + hash2(i, 1, 601) * 0.14);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * len, cy + Math.sin(ang) * len);
      ctx.stroke();
    }

    const leafColors = [
      '#244622', '#2d5628', '#33632c',
      '#3c7233', '#49823a', '#599441', '#6ba347',
    ];

    for (let i = 0; i < 115; i++) {
      const layer = i / 115;
      const ang = hash2(i, 2, 613) * Math.PI * 2;
      const radius = Math.sqrt(hash2(i, 3, 619)) * size * 0.37;
      const lx = cx + Math.cos(ang) * radius;
      const ly = cy + Math.sin(ang) * radius;
      const leafLen = size * (0.065 + hash2(i, 4, 631) * 0.055);
      const leafWid = leafLen * (0.42 + hash2(i, 5, 641) * 0.16);
      const rot = ang + (hash2(i, 6, 647) - 0.5) * 1.4;

      const colorIdx = Math.min(
        leafColors.length - 1,
        Math.floor(layer * leafColors.length * 0.85 + hash2(i, 7, 653) * 1.6)
      );

      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rot);

      ctx.fillStyle = leafColors[colorIdx];
      ctx.beginPath();
      ctx.moveTo(-leafLen * 0.5, 0);
      ctx.quadraticCurveTo(0, -leafWid, leafLen * 0.55, 0);
      ctx.quadraticCurveTo(0, leafWid, -leafLen * 0.5, 0);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 255, 210, 0.14)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-leafLen * 0.4, 0);
      ctx.lineTo(leafLen * 0.4, 0);
      ctx.stroke();

      ctx.restore();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  /** 12. Alpha 镂空随风摆动草丛贴图 */
  private buildGrassTuftTexture(size: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const blades = 22;
    for (let i = 0; i < blades; i++) {
      const baseX = size * (0.14 + (i / (blades - 1)) * 0.72) + (hash2(i, 1, 701) - 0.5) * 10;
      const height = size * (0.45 + hash2(i, 2, 709) * 0.42);
      const lean = (hash2(i, 3, 719) - 0.5) * size * 0.28;
      const width = 6 + hash2(i, 4, 727) * 5;

      const grad = ctx.createLinearGradient(baseX, size, baseX + lean, size - height);
      grad.addColorStop(0, '#274923');
      grad.addColorStop(0.55, '#3e6e31');
      grad.addColorStop(1, '#689c45');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(baseX - width * 0.5, size);
      ctx.quadraticCurveTo(baseX + lean * 0.4, size - height * 0.55, baseX + lean, size - height);
      ctx.quadraticCurveTo(baseX + lean * 0.45 + width * 0.4, size - height * 0.5, baseX + width * 0.5, size);
      ctx.closePath();
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  /** 13. 校训文化巨石书法铭文贴图 */
  private buildMottoPlaqueTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 384;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#c0bab0';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 6000; i++) {
      const x = Math.random() * canvas.width;
      const y = Math.random() * canvas.height;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(60,55,50,0.14)' : 'rgba(255,255,255,0.12)';
      ctx.fillRect(x, y, 3, 3);
    }

    ctx.strokeStyle = '#8b261d';
    ctx.lineWidth = 8;
    ctx.strokeRect(24, 24, canvas.width - 48, canvas.height - 48);

    ctx.font = 'bold 104px "KaiTi", "STKaiti", "Songti SC", "Microsoft YaHei", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = 'rgba(40, 12, 8, 0.45)';
    ctx.fillText('厚德博学 · 笃行致远', canvas.width / 2 + 4, canvas.height / 2 + 5);

    const grad = ctx.createLinearGradient(0, 110, 0, 270);
    grad.addColorStop(0, '#c73626');
    grad.addColorStop(1, '#8c1e16');
    ctx.fillStyle = grad;
    ctx.fillText('厚德博学 · 笃行致远', canvas.width / 2, canvas.height / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  /** 14. 正大门白色干挂花岗岩校名贴图（按实景图一：白底石缝 + 红色行书「常德市鼎城区第一中学」） */
  private buildGateSignTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1536;
    canvas.height = 192;
    const ctx = canvas.getContext('2d')!;

    // 浅灰白干挂花岗岩底色 + 细腻石材颗粒
    ctx.fillStyle = '#e6eaef';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 4500; i++) {
      const x = (hash2(i, 1, 809) * canvas.width) | 0;
      const y = (hash2(i, 2, 811) * canvas.height) | 0;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(90,98,108,0.08)' : 'rgba(255,255,255,0.16)';
      ctx.fillRect(x, y, 2, 2);
    }

    // 干挂石材拼缝线
    ctx.strokeStyle = 'rgba(110, 118, 128, 0.28)';
    ctx.lineWidth = 2;
    for (let gx = 192; gx < canvas.width; gx += 192) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, canvas.height);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(0, canvas.height * 0.5);
    ctx.lineTo(canvas.width, canvas.height * 0.5);
    ctx.stroke();

    // 红色立体行书大字「常德市鼎城区第一中学」
    ctx.font = 'bold 96px "KaiTi", "STKaiti", "FangSong", "SimSun", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const title = '常 德 市 鼎 城 区 第 一 中 学';
    ctx.fillStyle = 'rgba(42, 14, 14, 0.32)';
    ctx.fillText(title, canvas.width / 2 + 4, canvas.height / 2 + 5);

    const redGrad = ctx.createLinearGradient(0, 36, 0, 156);
    redGrad.addColorStop(0, '#c42422');
    redGrad.addColorStop(0.55, '#9f1918');
    redGrad.addColorStop(1, '#781010');
    ctx.fillStyle = redGrad;
    ctx.fillText(title, canvas.width / 2, canvas.height / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  /** 14B. 主教学楼门厅红底金字标语横幅（按实景图二） */
  private buildMainBannerTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#9c1c1a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#e5bd5c';
    ctx.lineWidth = 4;
    ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);

    ctx.font = 'bold 58px "SimHei", "Microsoft YaHei", "KaiTi", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillText('办  人  民  满  意  教  育', canvas.width / 2 + 2, canvas.height / 2 + 3);
    ctx.fillStyle = '#ffe58f';
    ctx.fillText('办  人  民  满  意  教  育', canvas.width / 2, canvas.height / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  /** 15. 校园红旗织物纹理（带布料微纹与左上角五星图案） */
  private buildFlagTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 320;
    const ctx = canvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    grad.addColorStop(0, '#d61c1c');
    grad.addColorStop(1, '#b81414');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 细微布料编织横竖纹
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    for (let y = 0; y < canvas.height; y += 4) {
      ctx.fillRect(0, y, canvas.width, 1);
    }

    const drawStar = (cx: number, cy: number, outerR: number, rotRad: number): void => {
      const innerR = outerR * 0.382;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotRad);
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fillStyle = '#ffde38';
      ctx.fill();
      ctx.restore();
    };

    drawStar(86, 86, 36, 0);
    drawStar(154, 42, 12, 0.35);
    drawStar(176, 76, 12, 0.6);
    drawStar(174, 118, 12, 0.15);
    drawStar(150, 148, 12, 0.45);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.anisotropy;
    tex.needsUpdate = true;
    this.disposables.push(tex);
    return tex;
  }

  public dispose(): void {
    for (const tex of this.disposables) {
      tex.dispose();
    }
    this.disposables.length = 0;
  }
}

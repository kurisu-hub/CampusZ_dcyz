import * as THREE from 'three';
import type { PBRTextureSet } from './ProceduralPBR';

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * 通用周期性平铺噪声库（结合 Saltline 的周期性 Voronoi 骨料/气孔 + 多倍频 FBM + 扭曲裂纹算法）
 * 输出: rgb = Albedo (sRGB), a = Height (供第二遍 GPU Sobel 生成高精度法线与粗糙度)
 */
const NOISE_LIB_GLSL = /* glsl */ `
  precision highp float;
  varying vec2 vUv;

  vec3 hash32(vec2 p, vec2 per, float seed) {
    p = mod(p, per);
    vec3 q = vec3(
      dot(p, vec2(127.1, 311.7)) + seed * 37.3,
      dot(p, vec2(269.5, 183.3)) + seed * 73.1,
      dot(p, vec2(419.2, 371.9)) + seed * 19.7
    );
    return fract(sin(q) * 43758.5453);
  }

  float vnoise(vec2 p, vec2 per, float seed) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash32(i, per, seed).x;
    float b = hash32(i + vec2(1.0, 0.0), per, seed).x;
    float c = hash32(i + vec2(0.0, 1.0), per, seed).x;
    float d = hash32(i + vec2(1.0, 1.0), per, seed).x;
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 uv, vec2 per, int octaves, float seed) {
    float sum = 0.0;
    float amp = 0.5;
    float norm = 0.0;
    vec2 freq = per;
    for (int i = 0; i < 6; i++) {
      if (i >= octaves) break;
      sum += amp * vnoise(uv * freq, freq, seed + float(i) * 13.7);
      norm += amp;
      amp *= 0.5;
      freq *= 2.0;
    }
    return sum / max(norm, 1e-4);
  }

  // 周期无缝 Voronoi: x = 最近距离 F1, y = 次近距离 F2, z/w = 晶胞随机 ID
  vec4 vor(vec2 uv, vec2 per, float seed) {
    vec2 p = uv * per;
    vec2 ip = floor(p);
    vec2 fp = fract(p);
    float f1 = 8.0;
    float f2 = 8.0;
    vec2 id = vec2(0.0);
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec3 rnd = hash32(ip + g, per, seed);
        vec2 o = g + rnd.xy - fp;
        float d = length(o);
        if (d < f1) {
          f2 = f1;
          f1 = d;
          id = rnd.yz;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return vec4(f1, f2, id.x, id.y);
  }
`;

/**
 * 1. 常德鼎城一中正大门专属：干挂芝麻白/白麻花岗岩幕墙大板
 * - 交错建筑幕墙石材分格 + 深色干挂胶缝 + 石板边缘微倒角 AO
 * - 双尺度 Voronoi 云母黑点/石英晶斑 + 轻微雨水垂流风化痕
 */
const WHITE_GRANITE_CLADDING_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    float cols = 3.0;
    float rows = 6.0;
    float y = vUv.y * rows;
    float row = floor(y);
    float x = vUv.x * cols + 0.5 * mod(row, 2.0);
    float colIdx = floor(x);
    vec2 f = vec2(fract(x), fract(y));
    vec3 id = hash32(vec2(colIdx, row), vec2(cols, rows), 43.0);

    // 干挂石板边缘微崩口与窄胶缝
    float microChip = fbm(vUv, vec2(72.0), 3, 45.0);
    vec2 edgeDist = min(f, 1.0 - f) * vec2(170.0, 92.0);
    float jointW = 1.65 + (microChip - 0.5) * 0.7;
    float dm = min(edgeDist.x, edgeDist.y);
    float slabMask = smoothstep(jointW, jointW + 1.35, dm);
    float bevel = smoothstep(jointW, jointW + 4.8, dm);

    // 双尺度花岗岩矿物晶体斑点（黑云母细点 + 长石微晶 + 石英亮点）
    vec4 g1 = vor(vUv, vec2(168.0), 47.0);
    vec4 g2 = vor(vUv + 0.23, vec2(280.0), 51.0);
    float darkMica = step(g1.z, 0.22) * smoothstep(0.36, 0.12, g1.x)
                   + step(g2.z, 0.16) * smoothstep(0.34, 0.12, g2.x) * 0.65;
    float quartz = step(0.78, g1.z) * smoothstep(0.42, 0.14, g1.x);

    float mid = fbm(vUv, vec2(12.0), 4, 53.0);
    float rain = fbm(vUv, vec2(20.0, 2.0), 4, 59.0);

    // 单块干挂白麻石板自然矿脉微色差
    vec3 cA = vec3(0.85, 0.87, 0.89);
    vec3 cB = vec3(0.91, 0.92, 0.94);
    vec3 stone = mix(cA, cB, id.x);
    stone = mix(stone, vec3(0.88, 0.87, 0.85), id.y * 0.35);
    stone *= 0.94 + 0.12 * mid;
    stone *= 1.0 - smoothstep(0.58, 0.88, rain) * 0.08;
    stone = mix(stone, vec3(0.36, 0.38, 0.41), clamp(darkMica, 0.0, 1.0) * 0.52);
    stone = mix(stone, vec3(0.97, 0.98, 0.99), quartz * 0.42);

    // 胶缝底侧微弱雨水浸润暗边 + 干挂深灰耐候胶缝
    float bottomDrip = smoothstep(0.14, 0.0, f.y) * smoothstep(0.45, 0.85, rain) * 0.08;
    stone *= 1.0 - bottomDrip;

    vec3 seamCol = vec3(0.25, 0.27, 0.30) * (0.85 + 0.3 * microChip);
    float jointAO = mix(0.60, 1.0, bevel);
    vec3 col = mix(seamCol, stone, slabMask) * jointAO;

    float h = mix(
      0.08,
      0.68 + bevel * 0.22 + (mid - 0.5) * 0.07 - clamp(darkMica, 0.0, 1.0) * 0.06 + (id.z - 0.5) * 0.05,
      slabMask
    );
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, 0.0, 1.0));
  }
`;

/**
 * 2. 经典烧结红砖墙（Saltline Tn.brick 同款腐蚀灰缝 + 窑变色差 + 气孔泛碱）
 */
const BRICK_ALBEDO_HEIGHT_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    float rows = 18.0;
    float cols = 6.0;
    float y = vUv.y * rows;
    float row = floor(y);
    float x = vUv.x * cols + 0.5 * mod(row, 2.0);
    float colIdx = floor(x);
    vec2 f = vec2(fract(x), fract(y));
    vec3 id = hash32(vec2(colIdx, row), vec2(cols, rows), 4.0);

    float edgeChip = fbm(vUv, vec2(48.0), 3, 2.0);
    vec2 edgeDist = min(f, 1.0 - f) * vec2(180.0, 68.0);
    float mortarW = 4.2 + (edgeChip - 0.5) * 3.8;
    float dm = min(edgeDist.x, edgeDist.y);
    float brickMask = smoothstep(mortarW, mortarW + 2.4, dm);

    float fine = fbm(vUv, vec2(160.0), 3, 5.0);
    float mid = fbm(vUv, vec2(24.0), 4, 7.0);
    float pit = smoothstep(0.68, 0.82, fbm(vUv, vec2(84.0), 3, 9.0));

    vec3 c1 = vec3(0.64, 0.31, 0.24);
    vec3 c2 = vec3(0.50, 0.23, 0.18);
    vec3 c = mix(c1, c2, id.x);
    c = mix(c, vec3(0.38, 0.20, 0.17), smoothstep(0.72, 1.0, id.y));
    c = mix(c, vec3(0.70, 0.42, 0.30), smoothstep(0.82, 1.0, id.z));
    c *= (0.84 + 0.32 * mid) * (0.92 + 0.16 * fine);
    c *= 1.0 - pit * 0.32;

    vec3 mortarCol = vec3(0.55, 0.53, 0.49) * (0.78 + 0.42 * fine);
    float jointAO = mix(0.62, 1.0, smoothstep(mortarW - 1.5, mortarW + 5.0, dm));
    float soot = smoothstep(0.52, 0.84, fbm(vUv, vec2(4.0), 4, 11.0));
    float efflor = smoothstep(0.72, 0.88, fbm(vUv, vec2(6.0), 4, 15.0)) * brickMask;

    vec3 col = mix(mortarCol, c, brickMask) * jointAO * (1.0 - soot * 0.24);
    col = mix(col, vec3(0.76, 0.74, 0.70), efflor * 0.22);

    float h = mix(
      0.16 + fine * 0.08,
      0.74 + (mid - 0.5) * 0.14 + (fine - 0.5) * 0.10 - pit * 0.22 + (id.x - 0.5) * 0.10,
      brickMask
    );
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, 0.0, 1.0));
  }
`;

/**
 * 3. 清水混凝土与基座石材（Voronoi 气孔 + 扭曲微裂纹 + 模板分缝 + 雨水垂流渍）
 */
const CONCRETE_ALBEDO_HEIGHT_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    float big = fbm(vUv, vec2(3.0), 5, 1.0);
    float mid = fbm(vUv, vec2(14.0), 4, 2.0);
    float fine = fbm(vUv, vec2(140.0), 3, 3.0);

    vec4 po = vor(vUv, vec2(64.0), 5.0);
    float pore = step(po.z, 0.36) * smoothstep(0.18 * po.w + 0.03, 0.02, po.x);

    vec2 warp = vUv + (vec2(fbm(vUv, vec2(6.0), 3, 7.0), fbm(vUv, vec2(6.0), 3, 8.0)) - 0.5) * 0.10;
    vec4 cr = vor(warp, vec2(4.0), 9.0);
    float crack = smoothstep(0.008, 0.0015, cr.y - cr.x) * smoothstep(0.45, 0.65, fbm(vUv, vec2(3.0), 2, 10.0));

    vec2 seamDist = min(fract(vUv * 2.0), 1.0 - fract(vUv * 2.0));
    float seam = smoothstep(0.008, 0.002, min(seamDist.x, seamDist.y));
    float seamStain = smoothstep(0.07, 0.0, min(seamDist.x, seamDist.y) + (mid - 0.5) * 0.03);
    float rainStreak = fbm(vUv, vec2(24.0, 2.0), 4, 21.0);

    vec3 col = vec3(0.76, 0.75, 0.72) * (0.82 + 0.28 * big + 0.16 * (mid - 0.5));
    col *= 1.0 - smoothstep(0.55, 0.85, rainStreak) * 0.16;
    col *= 1.0 - pore * 0.42 - crack * 0.48 - seamStain * 0.18;
    col = mix(col, vec3(0.28, 0.27, 0.26), seam * 0.75);

    float h = 0.68 + (mid - 0.5) * 0.20 + (fine - 0.5) * 0.10 - pore * 0.35 - crack * 0.28;
    h = mix(h, 0.10, seam);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, 0.0, 1.0));
  }
`;

/**
 * 4. 柏油沥青车道面（Saltline Tn.asphalt 同款双尺度 Voronoi 碎石骨料 + 灌缝黑油带）
 */
const ASPHALT_ALBEDO_HEIGHT_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    vec4 a = vor(vUv, vec2(96.0), 1.0);
    vec4 b = vor(vUv + 0.37, vec2(192.0), 2.0);
    float big = fbm(vUv, vec2(4.0), 4, 5.0);
    float mid = fbm(vUv, vec2(24.0), 4, 6.0);
    float fine = fbm(vUv, vec2(220.0), 2, 7.0);

    float sa = smoothstep(0.45, 0.28, a.x) * step(a.z, 0.62);
    float sb = smoothstep(0.45, 0.28, b.x) * step(b.z, 0.85);
    float wearK = smoothstep(0.3, 0.7, big);

    vec3 stA = mix(vec3(0.32, 0.32, 0.34), vec3(0.50, 0.48, 0.45), a.w);
    vec3 stB = mix(vec3(0.28, 0.28, 0.30), vec3(0.46, 0.45, 0.43), b.w);
    vec3 col = vec3(0.21, 0.22, 0.24) * (0.84 + 0.34 * mid);
    col = mix(col, stB, sb * 0.65 * (0.45 + 0.55 * wearK));
    col = mix(col, stA, sa * 0.55 * (0.5 + 0.5 * wearK));
    col *= 0.86 + 0.28 * big;

    float cn = fbm(vUv + vec2(0.13, 0.4), vec2(2.0), 3, 9.0);
    float tarBand = smoothstep(0.015, 0.007, abs(cn - 0.5)) * smoothstep(0.42, 0.62, fbm(vUv, vec2(2.0), 2, 12.0));
    col = mix(col, vec3(0.10, 0.10, 0.11), tarBand * 0.88);

    float h = max(sa * (0.45 + 0.55 * a.w), sb * 0.5) * 0.6 + fine * 0.28 + mid * 0.12;
    h = mix(h, 0.76, tarBand * 0.85);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, 0.0, 1.0));
  }
`;

/**
 * 5. 广场火烧面花岗岩地砖铺装（Voronoi 晶体斑点 + 崩边砖缝 + 倒角 AO）
 */
const PAVERS_ALBEDO_HEIGHT_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    float cols = 4.0;
    float rows = 4.0;
    float y = vUv.y * rows;
    float row = floor(y);
    float x = vUv.x * cols + 0.5 * mod(row, 2.0);
    float colIdx = floor(x);
    vec2 f = vec2(fract(x), fract(y));
    vec3 id = hash32(vec2(colIdx, row), vec2(cols, rows), 31.0);

    float chip = fbm(vUv, vec2(56.0), 3, 33.0);
    vec2 d = min(f, 1.0 - f) * vec2(120.0, 120.0);
    float jointW = 2.6 + (chip - 0.5) * 1.8;
    float dm = min(d.x, d.y);
    float slabMask = smoothstep(jointW, jointW + 2.2, dm);
    float bevel = smoothstep(jointW, jointW + 6.5, dm);

    vec4 gr = vor(vUv, vec2(140.0), 35.0);
    float darkMica = step(gr.z, 0.20) * smoothstep(0.38, 0.15, gr.x);
    float quartz = step(0.82, gr.z) * smoothstep(0.40, 0.15, gr.x);
    float mid = fbm(vUv, vec2(16.0), 4, 37.0);

    vec3 stoneCol = mix(vec3(0.68, 0.66, 0.62), vec3(0.76, 0.73, 0.69), id.x);
    stoneCol = mix(stoneCol, vec3(0.73, 0.68, 0.63), id.y * 0.35);
    stoneCol *= 0.90 + 0.20 * mid;
    stoneCol = mix(stoneCol, vec3(0.32, 0.31, 0.30), darkMica * 0.55);
    stoneCol = mix(stoneCol, vec3(0.86, 0.85, 0.82), quartz * 0.45);

    vec3 mortarCol = vec3(0.30, 0.29, 0.27) * (0.8 + 0.4 * chip);
    float ao = mix(0.58, 1.0, bevel);
    vec3 col = mix(mortarCol, stoneCol, slabMask) * ao;

    float h = mix(0.10, 0.65 + bevel * 0.22 + (mid - 0.5) * 0.10 - darkMica * 0.06, slabMask);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), clamp(h, 0.0, 1.0));
  }
`;

/**
 * 6. 教学楼真石漆/外墙分格涂料（高明度中性底色，适配暖米黄/蓝白等建筑固有色乘算）
 */
const PLASTER_ALBEDO_HEIGHT_FRAG = /* glsl */ `
  ${NOISE_LIB_GLSL}
  void main() {
    float mid = fbm(vUv, vec2(18.0), 4, 71.0);
    float fine = fbm(vUv, vec2(160.0), 3, 73.0);
    float rain = fbm(vUv, vec2(22.0, 2.0), 4, 79.0);

    vec4 po = vor(vUv, vec2(110.0), 83.0);
    float grit = smoothstep(0.42, 0.16, po.x) * (po.w - 0.5) * 0.12;

    vec2 seamDist = min(fract(vUv * vec2(2.0, 3.0)), 1.0 - fract(vUv * vec2(2.0, 3.0)));
    float seam = smoothstep(0.010, 0.003, min(seamDist.x, seamDist.y));
    float bevel = smoothstep(0.003, 0.025, min(seamDist.x, seamDist.y));

    float val = 0.93 + (mid - 0.5) * 0.09 + (fine - 0.5) * 0.06 + grit;
    val -= smoothstep(0.58, 0.88, rain) * 0.08;
    val *= mix(0.76, 1.0, bevel);
    val = mix(val, 0.66, seam * 0.8);

    float h = mix(0.18, 0.72 + bevel * 0.12 + (mid - 0.5) * 0.14 + (fine - 0.5) * 0.10 + grit, 1.0 - seam);
    gl_FragColor = vec4(vec3(clamp(val, 0.0, 1.0)), clamp(h, 0.0, 1.0));
  }
`;

const SOBEL_NORMAL_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tAlbedoHeight;
  uniform float uTexel;
  uniform float uStrength;

  float hAt(vec2 o) {
    return texture2D(tAlbedoHeight, fract(vUv + o * uTexel)).a;
  }

  void main() {
    float tl = hAt(vec2(-1.0, -1.0));
    float t  = hAt(vec2( 0.0, -1.0));
    float tr = hAt(vec2( 1.0, -1.0));
    float l  = hAt(vec2(-1.0,  0.0));
    float r  = hAt(vec2( 1.0,  0.0));
    float bl = hAt(vec2(-1.0,  1.0));
    float b  = hAt(vec2( 0.0,  1.0));
    float br = hAt(vec2( 1.0,  1.0));

    float dx = (tr + 2.0 * r + br - (tl + 2.0 * l + bl)) * uStrength;
    float dy = (bl + 2.0 * b + br - (tl + 2.0 * t + tr)) * uStrength;
    vec3 n = normalize(vec3(-dx, -dy, 1.0));
    gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
  }
`;

const ROUGHNESS_FROM_HEIGHT_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tAlbedoHeight;
  uniform float uBaseRough;
  uniform float uRange;

  void main() {
    float h = texture2D(tAlbedoHeight, vUv).a;
    float r = clamp(uBaseRough + (0.55 - h) * uRange, 0.12, 0.98);
    gl_FragColor = vec4(vec3(r), 1.0);
  }
`;

/**
 * Saltline 同款 GPU GLSL 程序化 1024×1024 PBR 材质烘焙器：
 * 利用显卡在 ~10ms 内生成带 Voronoi 矿物晶斑/气孔、扭曲裂纹、腐蚀拼缝、雨水风化与高精度 Sobel 法线的工业级纹理
 */
export class GpuPBRGenerator {
  private readonly targets: THREE.WebGLRenderTarget[] = [];

  public readonly whiteGranite: PBRTextureSet;
  public readonly brick: PBRTextureSet;
  public readonly concrete: PBRTextureSet;
  public readonly asphalt: PBRTextureSet;
  public readonly pavers: PBRTextureSet;
  public readonly plaster: PBRTextureSet;

  constructor(renderer: THREE.WebGLRenderer, private readonly scans: { asphalt?: PBRTextureSet; pavers?: PBRTextureSet } = {}) {
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const passScene = new THREE.Scene();
    const quadMesh = new THREE.Mesh(quadGeo);
    quadMesh.frustumCulled = false;
    passScene.add(quadMesh);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevToneMapping = renderer.toneMapping;
    renderer.autoClear = true;
    renderer.toneMapping = THREE.NoToneMapping;

    const sobelMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: SOBEL_NORMAL_FRAG,
      uniforms: {
        tAlbedoHeight: { value: null },
        uTexel: { value: 1 / 1024 },
        uStrength: { value: 2.5 },
      },
      depthTest: false,
      depthWrite: false,
    });

    const roughMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: ROUGHNESS_FROM_HEIGHT_FRAG,
      uniforms: {
        tAlbedoHeight: { value: null },
        uBaseRough: { value: 0.82 },
        uRange: { value: 0.32 },
      },
      depthTest: false,
      depthWrite: false,
    });

    const bakeSet = (
      fragShader: string,
      size: number,
      normalStrength: number,
      baseRough: number,
      roughRange: number
    ): PBRTextureSet => {
      const makeRT = (isSRGB: boolean): THREE.WebGLRenderTarget => {
        const rt = new THREE.WebGLRenderTarget(size, size, {
          depthBuffer: false,
          stencilBuffer: false,
          generateMipmaps: true,
          minFilter: THREE.LinearMipmapLinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.RepeatWrapping,
          wrapT: THREE.RepeatWrapping,
          anisotropy: aniso,
          colorSpace: isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace,
        });
        this.targets.push(rt);
        return rt;
      };

      const albedoRT = makeRT(true);
      const normalRT = makeRT(false);
      const roughRT = makeRT(false);

      const surfMat = new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERT,
        fragmentShader: fragShader,
        depthTest: false,
        depthWrite: false,
      });

      quadMesh.material = surfMat;
      renderer.setRenderTarget(albedoRT);
      renderer.render(passScene, orthoCam);

      sobelMat.uniforms.tAlbedoHeight.value = albedoRT.texture;
      sobelMat.uniforms.uTexel.value = 1 / size;
      sobelMat.uniforms.uStrength.value = normalStrength;
      quadMesh.material = sobelMat;
      renderer.setRenderTarget(normalRT);
      renderer.render(passScene, orthoCam);

      roughMat.uniforms.tAlbedoHeight.value = albedoRT.texture;
      roughMat.uniforms.uBaseRough.value = baseRough;
      roughMat.uniforms.uRange.value = roughRange;
      quadMesh.material = roughMat;
      renderer.setRenderTarget(roughRT);
      renderer.render(passScene, orthoCam);

      surfMat.dispose();

      return {
        map: albedoRT.texture,
        normalMap: normalRT.texture,
        roughnessMap: roughRT.texture,
      };
    };

    this.whiteGranite = bakeSet(WHITE_GRANITE_CLADDING_FRAG, 1024, 2.5, 0.68, 0.34);
    this.brick = bakeSet(BRICK_ALBEDO_HEIGHT_FRAG, 1024, 3.2, 0.84, 0.28);
    this.concrete = bakeSet(CONCRETE_ALBEDO_HEIGHT_FRAG, 1024, 2.4, 0.80, 0.30);
    this.asphalt = scans.asphalt ?? bakeSet(ASPHALT_ALBEDO_HEIGHT_FRAG, 1024, 0.7, 0.86, 0.34);
    this.pavers = scans.pavers ?? bakeSet(PAVERS_ALBEDO_HEIGHT_FRAG, 1024, 1.1, 0.76, 0.32);
    this.plaster = bakeSet(PLASTER_ALBEDO_HEIGHT_FRAG, 1024, 2.1, 0.84, 0.26);

    renderer.toneMapping = prevToneMapping;
    renderer.autoClear = prevAutoClear;
    renderer.setRenderTarget(prevTarget);

    sobelMat.dispose();
    roughMat.dispose();
    quadGeo.dispose();
  }

  public dispose(): void {
    for (const set of Object.values(this.scans)) {
      if (set) Object.values(set).forEach((texture: THREE.Texture) => texture.dispose());
    }
    for (const rt of this.targets) {
      rt.dispose();
    }
    this.targets.length = 0;
  }
}

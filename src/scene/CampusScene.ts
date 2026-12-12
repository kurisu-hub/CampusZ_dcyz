import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ContactShadowsPass } from './ContactShadowsPass';
import type { GameMode } from '../types';
import { AtmosphereSystem } from './AtmosphereSystem';

/**
 * 轻量电影感后期校色与暗角 Shader（呼应 Saltline 的暗角 + 微弱对比质感）
 */
const CINEMATIC_GRADE = /* glsl */ `
    uniform float uVignette;
    uniform float uContrast;
    uniform float uSaturation;
    vec3 gradeCampusColor(vec3 col, vec2 uv) {

      // 柔和对比度与饱和度微调
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;
      float shadows = 1.0 - smoothstep(0.05, 0.45, luma);
      float highlights = smoothstep(0.48, 0.90, luma);
      col *= mix(vec3(1.0), vec3(0.90, 0.98, 1.07), shadows);
      col *= mix(vec3(1.0), vec3(1.03, 1.0, 0.95), highlights);
      col = max(col, vec3(0.0));

      // 边缘柔和电影暗角
      vec2 centered = uv - 0.5;
      float distSq = dot(centered, centered);
      float vig = clamp(1.0 - distSq * uVignette * 2.4, 0.0, 1.0);
      return col * mix(1.0, vig, 0.85);
    }
`;

// 夜间 3D 和辉光共用约 900p 的像素预算。
const NIGHT_PIXEL_BUDGET = 1600 * 900;
const SHADOW_RANGE = 75;

/**
 * 管理 Three.js 渲染管线、AgX 电影色调映射、UnrealBloom 后处理、
 * 大气天空穹顶、PMREM 物理环境反射以及昼夜阴影光照系统
 */
export class CampusScene {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly atmosphere: AtmosphereSystem;

  private readonly composer: EffectComposer;
  private readonly contactPass: ContactShadowsPass;
  private readonly antialias = new SMAAPass(1, 1);
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  private readonly viewportSize = new THREE.Vector2();
  private readonly gradeUniforms = {
    uVignette: { value: 0.24 },
    uContrast: { value: 1.06 },
    uSaturation: { value: 1.08 },
  };

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly dirLight: THREE.DirectionalLight;
  private readonly fillBounceLight: THREE.DirectionalLight;
  private readonly resizeHandler: () => void;

  private currentMode: GameMode = 'day';
  private baseNightDirIntensity = 0.42;
  private lastShadowSnapX = Infinity;
  private lastShadowSnapZ = Infinity;
  private directionalShadowAge = 0;

  constructor(container: HTMLElement, sky?: THREE.Texture) {
    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(72, width / height, 0.1, 820);
    this.scene.add(this.camera);

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    // 限制最高 DPR 为 1.35，大幅降低高分屏与后处理像素负载，同时保持画面清晰
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.35));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    container.appendChild(this.renderer.domElement);

    // 永久使用 FogExp2（白天低密度、黑夜高密度），避免昼夜切换时触发全场景 Shader 重编译卡顿
    this.scene.fog = new THREE.FogExp2(0xcadbe8, 0.002);

    // 1. 环境半球光
    this.hemiLight = new THREE.HemisphereLight(0xd9efff, 0x4f6149, 0.72);
    this.hemiLight.position.set(0, 140, 0);
    this.scene.add(this.hemiLight);

    // 2. 入口与教学楼之间需同时覆盖行道树和建筑投影。
    this.dirLight = new THREE.DirectionalLight(0xffebd2, 2.55);
    this.dirLight.position.set(130, 115, -155);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.autoUpdate = false;
    const shadowSize = this.renderer.capabilities.maxTextureSize >= 8192 && width >= 1024 ? 4096 : 2048;
    this.dirLight.shadow.mapSize.setScalar(shadowSize);
    this.dirLight.shadow.camera.near = 8;
    this.dirLight.shadow.camera.far = 340;
    const shadowRange = SHADOW_RANGE;
    this.dirLight.shadow.camera.left = -shadowRange;
    this.dirLight.shadow.camera.right = shadowRange;
    this.dirLight.shadow.camera.top = shadowRange;
    this.dirLight.shadow.camera.bottom = -shadowRange;
    this.dirLight.shadow.bias = -0.000055;
    this.dirLight.shadow.normalBias = 0.022;
    this.dirLight.shadow.radius = 2.0;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // 3. 弱反向天光补光，避免建筑背阴面死黑
    this.fillBounceLight = new THREE.DirectionalLight(0x88b4dc, 0.35);
    this.fillBounceLight.position.set(-90, 60, 110);
    this.scene.add(this.fillBounceLight);

    // 4. 大气天空穹顶 + PMREM 环境反射 + 黑夜路灯体积光 + 微雨
    this.atmosphere = new AtmosphereSystem(this.scene, this.renderer, sky);

    // 5. 在 AgX 和 sRGB 转换后直接做校色，省掉一次全屏缓冲读写。
    this.composer = new EffectComposer(this.renderer);
    // 后处理会交换读写缓冲，两侧均提供当前帧的深度。
    for (const buffer of [this.composer.readBuffer, this.composer.writeBuffer]) {
      buffer.depthTexture = new THREE.DepthTexture(buffer.width, buffer.height);
    }
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.contactPass = new ContactShadowsPass(this.camera);
    this.composer.addPass(this.contactPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.22, // strength
      0.55, // radius
      0.88  // threshold（仅高光灯源、太阳、枪口火光、僵尸发光眼触发辉光）
    );
    this.composer.addPass(this.bloomPass);

    this.outputPass = new OutputPass();
    Object.assign(this.outputPass.uniforms, this.gradeUniforms);
    this.outputPass.material.fragmentShader = this.outputPass.material.fragmentShader
      .replace('#include <colorspace_pars_fragment>', '#include <colorspace_pars_fragment>\n' + CINEMATIC_GRADE)
      .replace(/\}\s*$/, '  gl_FragColor.rgb = gradeCampusColor(gl_FragColor.rgb, vUv);\n}');
    this.composer.addPass(this.outputPass);
    this.composer.addPass(this.antialias);

    this.applyMode('day');

    this.resizeHandler = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.composer.setSize(w, h);
      this.updateRenderScale();
    };
    window.addEventListener('resize', this.resizeHandler);
  }

  public applyMode(mode: GameMode): void {
    this.currentMode = mode;
    this.atmosphere.applyMode(mode);

    const fog = this.scene.fog as THREE.FogExp2;

    if (mode === 'day') {
      this.scene.background = null;
      fog.color.setHex(0xbccad5);
      fog.density = 0.0039;

      this.hemiLight.color.setHex(0xd4ecff);
      this.hemiLight.groundColor.setHex(0x6e6452);
      this.hemiLight.intensity = 0.48;

      this.dirLight.color.setHex(0xffdbab);
      this.dirLight.intensity = 6.2;

      this.fillBounceLight.color.setHex(0x9bc5e8);
      this.fillBounceLight.intensity = 0.13;

      this.renderer.toneMappingExposure = 1.12;
      this.bloomPass.strength = 0.085;
      this.bloomPass.threshold = 1.55;
      this.gradeUniforms.uVignette.value = 0.14;
      this.gradeUniforms.uContrast.value = 1.12;
      this.gradeUniforms.uSaturation.value = 1.04;
    } else {
      this.scene.background = null;
      fog.color.setHex(0x091426);
      fog.density = 0.0175;

      this.hemiLight.color.setHex(0x284370);
      this.hemiLight.groundColor.setHex(0x0c111b);
      this.hemiLight.intensity = 0.42;

      this.dirLight.color.setHex(0x7aa2e3);
      this.dirLight.intensity = this.baseNightDirIntensity;

      this.fillBounceLight.color.setHex(0x2d4369);
      this.fillBounceLight.intensity = 0.16;

      this.renderer.toneMappingExposure = 1.02;
      this.bloomPass.strength = 0.29;
      this.bloomPass.threshold = 0.78;
      this.gradeUniforms.uVignette.value = 0.42;
      this.gradeUniforms.uContrast.value = 1.08;
      this.gradeUniforms.uSaturation.value = 1.04;
    }

    this.updateRenderScale();
    this.lastShadowSnapX = Infinity;
    this.dirLight.shadow.needsUpdate = true;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** 等待当前场景材质编译完成，支持并行编译的浏览器可继续刷新启动提示。 */
  public async prewarmShaders(): Promise<void> {
    const previousTarget = this.renderer.getRenderTarget();
    // 首帧先画到后处理缓冲区，按该目标编译可避免为屏幕再生成一套材质程序。
    this.renderer.setRenderTarget(this.composer.readBuffer);
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } finally {
      this.renderer.setRenderTarget(previousTarget);
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** 更新天气与月光。月光和手电筒独立重绘各自的阴影贴图。 */
  public update(
    delta: number,
    playerPos: THREE.Vector3,
    flashlightShadowDirty = false,
    hasMovingCasters = false
  ): void {
    const lightning = this.atmosphere.update(delta, playerPos);
    const isNight = this.currentMode === 'night';
    const sunDir = isNight ? this.atmosphere.nightMoonDir : this.atmosphere.daySunDir;

    const texelSize = (SHADOW_RANGE * 2) / this.dirLight.shadow.mapSize.x;
    const snapX = Math.round(playerPos.x / texelSize) * texelSize;
    const snapZ = Math.round(playerPos.z / texelSize) * texelSize;

    const recenterDistance = isNight ? 4 : 0.8;
    const movedFar = Math.abs(snapX - this.lastShadowSnapX) > recenterDistance
      || Math.abs(snapZ - this.lastShadowSnapZ) > recenterDistance;

    if (movedFar) {
      this.lastShadowSnapX = snapX;
      this.lastShadowSnapZ = snapZ;
      this.dirLight.target.position.set(snapX, 0, snapZ);
      this.dirLight.position.set(
        snapX + sunDir.x * 155,
        sunDir.y * 155,
        snapZ + sunDir.z * 155
      );
      this.dirLight.target.updateMatrixWorld();
    }

    this.directionalShadowAge += delta;
    const directionalDirty = movedFar || (isNight && hasMovingCasters && this.directionalShadowAge >= 0.3);
    if (directionalDirty) {
      this.directionalShadowAge = 0;
      this.dirLight.shadow.needsUpdate = true;
    }
    if (flashlightShadowDirty || directionalDirty) this.renderer.shadowMap.needsUpdate = true;
    if (isNight) {
      this.dirLight.intensity = this.baseNightDirIntensity + lightning * 1.15;
    }
  }

  public render(): void {
    this.composer.render();
  }

  public getRenderResolution(): [number, number] {
    const target = this.composer.readBuffer;
    return [Math.floor(target.width), Math.floor(target.height)];
  }

  /** 按窗口宽高比限制夜间离屏渲染像素，最终输出继续由原画布承担。 */
  private updateRenderScale(): void {
    const { x, y } = this.renderer.getSize(this.viewportSize);
    const pixelRatio = this.renderer.getPixelRatio();
    const scale = this.currentMode === 'night'
      ? Math.min(pixelRatio, Math.sqrt(NIGHT_PIXEL_BUDGET / Math.max(1, x * y)))
      : pixelRatio;
    this.composer.setPixelRatio(scale);
  }

  /** 在启动遮罩后绘制预热对象，并标记下次渲染重新生成主阴影。 */
  public renderWarmup(playerPos: THREE.Vector3): void {
    this.update(0, playerPos);
    this.render();
    this.dirLight.shadow.needsUpdate = true;
    this.renderer.shadowMap.needsUpdate = true;
  }

  public dispose(): void {
    window.removeEventListener('resize', this.resizeHandler);
    this.atmosphere.dispose();
    this.contactPass.dispose();
    this.antialias.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}

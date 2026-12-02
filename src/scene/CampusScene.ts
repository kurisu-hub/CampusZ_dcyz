import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { GameMode } from '../types';
import { AtmosphereSystem } from './AtmosphereSystem';

/**
 * 轻量电影感后期校色与暗角 Shader（呼应 Saltline 的暗角 + 微弱对比质感）
 */
const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.24 },
    uContrast: { value: 1.06 },
    uSaturation: { value: 1.08 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uContrast;
    uniform float uSaturation;
    varying vec2 vUv;

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;

      // 柔和对比度与饱和度微调
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;
      col = max(col, vec3(0.0));

      // 边缘柔和电影暗角
      vec2 centered = vUv - 0.5;
      float distSq = dot(centered, centered);
      float vig = clamp(1.0 - distSq * uVignette * 2.4, 0.0, 1.0);
      col *= mix(1.0, vig, 0.85);

      gl_FragColor = vec4(col, tex.a);
    }
  `,
};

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
  private readonly bloomPass: UnrealBloomPass;
  private readonly gradePass: ShaderPass;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly dirLight: THREE.DirectionalLight;
  private readonly fillBounceLight: THREE.DirectionalLight;
  private readonly resizeHandler: () => void;

  private currentMode: GameMode = 'day';
  private baseNightDirIntensity = 0.42;
  private lastShadowSnapX = Infinity;
  private lastShadowSnapZ = Infinity;
  private shadowFrameCounter = 0;

  constructor(container: HTMLElement) {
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

    // 2. 主方向光（1024x1024 + 紧缩 ±54m 视锥 + 按需更新，兼顾锐利阴影与高帧率）
    this.dirLight = new THREE.DirectionalLight(0xffebd2, 2.55);
    this.dirLight.position.set(130, 115, -155);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.width = 1024;
    this.dirLight.shadow.mapSize.height = 1024;
    this.dirLight.shadow.camera.near = 8;
    this.dirLight.shadow.camera.far = 340;
    const shadowRange = 54;
    this.dirLight.shadow.camera.left = -shadowRange;
    this.dirLight.shadow.camera.right = shadowRange;
    this.dirLight.shadow.camera.top = shadowRange;
    this.dirLight.shadow.camera.bottom = -shadowRange;
    this.dirLight.shadow.bias = -0.00018;
    this.dirLight.shadow.normalBias = 0.06;
    this.dirLight.shadow.radius = 2.0;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // 3. 弱反向天光补光，避免建筑背阴面死黑
    this.fillBounceLight = new THREE.DirectionalLight(0x88b4dc, 0.35);
    this.fillBounceLight.position.set(-90, 60, 110);
    this.scene.add(this.fillBounceLight);

    // 4. 大气天空穹顶 + PMREM 环境反射 + 黑夜路灯体积光 + 微雨
    this.atmosphere = new AtmosphereSystem(this.scene, this.renderer);

    // 5. 后处理管线：RenderPass -> UnrealBloomPass -> OutputPass -> CinematicGrade
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.22, // strength
      0.55, // radius
      0.88  // threshold（仅高光灯源、太阳、枪口火光、僵尸发光眼触发辉光）
    );
    this.composer.addPass(this.bloomPass);

    this.composer.addPass(new OutputPass());

    this.gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);
    this.composer.addPass(this.gradePass);

    this.applyMode('day');

    this.resizeHandler = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.composer.setSize(w, h);
      this.bloomPass.setSize(w, h);
    };
    window.addEventListener('resize', this.resizeHandler);
  }

  public applyMode(mode: GameMode): void {
    this.currentMode = mode;
    this.atmosphere.applyMode(mode);

    const fog = this.scene.fog as THREE.FogExp2;

    if (mode === 'day') {
      this.scene.background = null;
      fog.color.setHex(0xcadbe8);
      fog.density = 0.002;

      this.hemiLight.color.setHex(0xd4ecff);
      this.hemiLight.groundColor.setHex(0x6e6452);
      this.hemiLight.intensity = 0.62;

      this.dirLight.color.setHex(0xffe6c4);
      this.dirLight.intensity = 2.6;

      this.fillBounceLight.color.setHex(0x9bc5e8);
      this.fillBounceLight.intensity = 0.34;

      this.renderer.toneMappingExposure = 1.04;
      this.bloomPass.strength = 0.18;
      this.bloomPass.threshold = 0.95;
      this.gradePass.uniforms.uVignette.value = 0.2;
      this.gradePass.uniforms.uContrast.value = 1.06;
      this.gradePass.uniforms.uSaturation.value = 1.08;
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
      this.bloomPass.strength = 0.42;
      this.bloomPass.threshold = 0.78;
      this.gradePass.uniforms.uVignette.value = 0.42;
      this.gradePass.uniforms.uContrast.value = 1.08;
      this.gradePass.uniforms.uSaturation.value = 1.04;
    }

    this.lastShadowSnapX = Infinity;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * 预热编译场景内全部 WebGL 着色器，消除首次点击黑夜模式或开枪时的卡顿
   */
  public prewarmShaders(): void {
    this.renderer.compile(this.scene, this.camera);
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * 每帧更新阴影（按步长/隔帧按需刷新，避免每帧全量重绘阴影贴图）、大气云层、细雨与偶发远景雷光
   */
  public update(delta: number, playerPos: THREE.Vector3): void {
    const lightning = this.atmosphere.update(delta, playerPos);

    const sunDir =
      this.currentMode === 'day'
        ? this.atmosphere.daySunDir
        : this.atmosphere.nightMoonDir;

    const texelSize = (54 * 2) / 1024;
    const snapX = Math.round(playerPos.x / texelSize) * texelSize;
    const snapZ = Math.round(playerPos.z / texelSize) * texelSize;

    const movedFar =
      Math.abs(snapX - this.lastShadowSnapX) > 0.8 ||
      Math.abs(snapZ - this.lastShadowSnapZ) > 0.8;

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
      this.renderer.shadowMap.needsUpdate = true;
    }

    if (this.currentMode === 'night') {
      this.dirLight.intensity = this.baseNightDirIntensity + lightning * 1.15;
      // 黑夜手电筒动态阴影每 2 帧刷新一次，兼顾实时动态感与高帧率
      this.shadowFrameCounter = (this.shadowFrameCounter + 1) % 2;
      if (this.shadowFrameCounter === 0) {
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    window.removeEventListener('resize', this.resizeHandler);
    this.atmosphere.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}

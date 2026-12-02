import * as THREE from 'three';
import type { GameMode } from '../types';

/**
 * 管理 Three.js 核心渲染器、主场景、相机以及白天/黑夜光照与雾效切换
 */
export class CampusScene {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly dirLight: THREE.DirectionalLight;
  private readonly daySkyColor = new THREE.Color(0x8ecae6);
  private readonly nightSkyColor = new THREE.Color(0x050a18);
  private readonly resizeHandler: () => void;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(72, width / height, 0.1, 220);
    // 将相机加入场景，方便挂接第一人称手电筒与枪口闪光效果
    this.scene.add(this.camera);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    container.appendChild(this.renderer.domElement);

    // 环境半球光
    this.hemiLight = new THREE.HemisphereLight(0xdff4ff, 0x4b6e44, 0.95);
    this.hemiLight.position.set(0, 60, 0);
    this.scene.add(this.hemiLight);

    // 主方向光（太阳光 / 月光）
    this.dirLight = new THREE.DirectionalLight(0xfff5dc, 1.4);
    this.dirLight.position.set(35, 58, 28);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.width = 2048;
    this.dirLight.shadow.mapSize.height = 2048;
    this.dirLight.shadow.camera.near = 5;
    this.dirLight.shadow.camera.far = 160;
    const shadowRange = 62;
    this.dirLight.shadow.camera.left = -shadowRange;
    this.dirLight.shadow.camera.right = shadowRange;
    this.dirLight.shadow.camera.top = shadowRange;
    this.dirLight.shadow.camera.bottom = -shadowRange;
    this.dirLight.shadow.bias = -0.0005;
    this.scene.add(this.dirLight);

    this.applyMode('day');

    this.resizeHandler = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this.resizeHandler);
  }

  public applyMode(mode: GameMode): void {
    if (mode === 'day') {
      this.scene.background = this.daySkyColor;
      this.scene.fog = new THREE.Fog(0x9bd6f0, 60, 175);

      this.hemiLight.color.setHex(0xe3f6ff);
      this.hemiLight.groundColor.setHex(0x526b4b);
      this.hemiLight.intensity = 0.95;

      this.dirLight.color.setHex(0xfff5db);
      this.dirLight.intensity = 1.45;
      this.dirLight.position.set(35, 58, 28);
      this.renderer.toneMappingExposure = 1.08;
    } else {
      this.scene.background = this.nightSkyColor;
      // 黑夜模式使用指数雾效（FogExp2）营造神秘紧张氛围
      this.scene.fog = new THREE.FogExp2(0x050a18, 0.032);

      this.hemiLight.color.setHex(0x1e335c);
      this.hemiLight.groundColor.setHex(0x090d16);
      this.hemiLight.intensity = 0.34;

      this.dirLight.color.setHex(0x5b7ec4);
      this.dirLight.intensity = 0.24;
      this.dirLight.position.set(-30, 48, -25);
      this.renderer.toneMappingExposure = 0.95;
    }
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    window.removeEventListener('resize', this.resizeHandler);
    this.renderer.dispose();
  }
}

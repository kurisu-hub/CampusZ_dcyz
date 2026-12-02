import * as THREE from 'three';
import { WEAPON_CONFIG } from '../config';
import type { GameMode } from '../types';
import type { ZombieHitResult, ZombieManager } from './ZombieManager';

export interface WeaponCallbacks {
  canFire: () => boolean;
  onShotResult: (result: ZombieHitResult) => void;
}

/**
 * 简易第一人称射击系统（仅在黑夜模式生效）：
 * - 鼠标左键触发屏幕中心射线检测（Raycast），并考虑建筑遮挡
 * - 枪模后坐力动画 + 枪口闪光（Mesh + PointLight）+ 轻量合成枪声
 */
export class WeaponSystem {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly zombieManager: ZombieManager;
  private readonly callbacks: WeaponCallbacks;

  private environmentMeshes: THREE.Object3D[] = [];
  private mode: GameMode = 'day';

  private readonly raycaster = new THREE.Raycaster();
  private readonly screenCenter = new THREE.Vector2(0, 0);

  // 第一人称简易武器模型与枪口闪光
  private readonly weaponGroup = new THREE.Group();
  private readonly muzzleFlashMesh: THREE.Mesh;
  private readonly muzzleLight: THREE.PointLight;
  private readonly baseWeaponPos = new THREE.Vector3(0.28, -0.26, -0.52);

  private fireCooldown = 0;
  private muzzleFlashTimer = 0;
  private recoilOffset = 0;

  private audioCtx: AudioContext | null = null;
  private readonly onMouseDownHandler: (e: MouseEvent) => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    zombieManager: ZombieManager,
    callbacks: WeaponCallbacks
  ) {
    this.camera = camera;
    this.zombieManager = zombieManager;
    this.callbacks = callbacks;

    this.raycaster.far = WEAPON_CONFIG.MAX_RANGE;

    // 构建极简枪械占位模型（仅黑夜模式可见）
    this.weaponGroup.position.copy(this.baseWeaponPos);

    const gunBodyMat = new THREE.MeshStandardMaterial({
      color: 0x2b303a,
      roughness: 0.45,
      metalness: 0.65,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.34), gunBodyMat);
    this.weaponGroup.add(body);

    const barrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.022, 0.28, 10),
      new THREE.MeshStandardMaterial({ color: 0x16191f, metalness: 0.85, roughness: 0.3 })
    );
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.02, -0.26);
    this.weaponGroup.add(barrel);

    // 枪口闪光特效（火焰星芒占位 + 动态点光源）
    const flashGeo = new THREE.OctahedronGeometry(0.09, 0);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.92,
    });
    this.muzzleFlashMesh = new THREE.Mesh(flashGeo, flashMat);
    this.muzzleFlashMesh.position.set(0, 0.02, -0.44);
    this.muzzleFlashMesh.visible = false;
    this.weaponGroup.add(this.muzzleFlashMesh);

    this.muzzleLight = new THREE.PointLight(0xffb703, 18, 12, 2);
    this.muzzleLight.position.set(0, 0.05, -0.5);
    this.muzzleLight.visible = false;
    this.weaponGroup.add(this.muzzleLight);

    this.weaponGroup.visible = false;
    this.camera.add(this.weaponGroup);

    this.onMouseDownHandler = (e: MouseEvent) => {
      if (e.button === 0) {
        this.tryFire();
      }
    };
    window.addEventListener('mousedown', this.onMouseDownHandler);
  }

  public setEnvironmentMeshes(meshes: THREE.Object3D[]): void {
    this.environmentMeshes = meshes;
  }

  public setMode(mode: GameMode): void {
    this.mode = mode;
    this.weaponGroup.visible = mode === 'night';
    if (mode !== 'night') {
      this.muzzleFlashMesh.visible = false;
      this.muzzleLight.visible = false;
    }
  }

  public update(delta: number): void {
    const dt = Math.min(delta, 0.05);

    if (this.fireCooldown > 0) {
      this.fireCooldown -= dt;
    }

    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.muzzleFlashMesh.visible = false;
        this.muzzleLight.visible = false;
      }
    }

    // 平滑恢复后坐力位置
    if (this.recoilOffset > 0.0005) {
      this.recoilOffset = THREE.MathUtils.lerp(this.recoilOffset, 0, Math.min(1, dt * 16));
      this.weaponGroup.position.set(
        this.baseWeaponPos.x,
        this.baseWeaponPos.y + this.recoilOffset * 0.25,
        this.baseWeaponPos.z + this.recoilOffset
      );
      this.weaponGroup.rotation.x = this.recoilOffset * 1.4;
    } else {
      this.recoilOffset = 0;
      this.weaponGroup.position.copy(this.baseWeaponPos);
      this.weaponGroup.rotation.x = 0;
    }
  }

  private tryFire(): void {
    if (this.mode !== 'night') return;
    if (!this.callbacks.canFire()) return;
    if (this.fireCooldown > 0) return;

    this.fireCooldown = WEAPON_CONFIG.FIRE_COOLDOWN;
    this.triggerMuzzleFeedback();
    this.playGunshotSound();

    // 从屏幕中心发出射线，同时检测僵尸与建筑，避免隔墙击中
    this.raycaster.setFromCamera(this.screenCenter, this.camera);
    const targets: THREE.Object3D[] = [
      ...this.zombieManager.getHitTargets(),
      ...this.environmentMeshes,
    ];
    const hits = this.raycaster.intersectObjects(targets, false);

    if (hits.length > 0) {
      const firstHit = hits[0];
      const zombieId = firstHit.object.userData?.zombieId as number | undefined;
      if (typeof zombieId === 'number') {
        const result = this.zombieManager.damageZombie(
          zombieId,
          WEAPON_CONFIG.DAMAGE,
          this.raycaster.ray.direction
        );
        this.callbacks.onShotResult(result);
        return;
      }
    }

    this.callbacks.onShotResult({
      hit: false,
      killed: false,
      kills: this.zombieManager.killCount,
    });
  }

  private triggerMuzzleFeedback(): void {
    this.muzzleFlashTimer = 0.06;
    this.muzzleFlashMesh.visible = true;
    this.muzzleFlashMesh.rotation.z = Math.random() * Math.PI * 2;
    const scale = 0.85 + Math.random() * 0.5;
    this.muzzleFlashMesh.scale.set(scale, scale, scale);
    this.muzzleLight.visible = true;
    this.recoilOffset = 0.09;
  }

  /**
   * 纯 Web Audio 合成短促枪声，无需外部音频文件
   */
  private playGunshotSound(): void {
    try {
      if (!this.audioCtx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }

      const now = this.audioCtx.currentTime;
      const duration = 0.11;
      const sampleRate = this.audioCtx.sampleRate;
      const buffer = this.audioCtx.createBuffer(1, Math.floor(sampleRate * duration), sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const decay = Math.pow(1 - i / data.length, 2.2);
        data[i] = (Math.random() * 2 - 1) * decay;
      }

      const noise = this.audioCtx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.audioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1600, now);
      filter.frequency.exponentialRampToValueAtTime(220, now + duration);

      const gain = this.audioCtx.createGain();
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.audioCtx.destination);
      noise.start(now);
    } catch {
      // 忽略浏览器音频策略限制
    }
  }

  public dispose(): void {
    window.removeEventListener('mousedown', this.onMouseDownHandler);
    this.camera.remove(this.weaponGroup);
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }
}

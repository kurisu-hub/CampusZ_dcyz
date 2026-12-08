import * as THREE from 'three';
import { WEAPON_CONFIG } from '../config';
import type { GameMode } from '../types';
import type { SoundEffects } from './SoundEffects';
import type { ZombieHitResult, ZombieManager } from './ZombieManager';

export interface WeaponCallbacks {
  canFire: () => boolean;
  onShotResult: (result: ZombieHitResult) => void;
}

/**
 * 第一人称射击系统（仅在黑夜模式生效）：
 * - 鼠标左键触发屏幕中心射线检测（Raycast），自动考虑建筑遮挡并支持爆头暴击
 * - 枪模后坐力动画 + 枪口闪光（Mesh + PointLight）
 * - Web Audio 合成枪声、命中反馈音与击杀确认音
 */
export class WeaponSystem {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly zombieManager: ZombieManager;
  private readonly sfx: SoundEffects;
  private readonly callbacks: WeaponCallbacks;

  private environmentMeshes: THREE.Object3D[] = [];
  private mode: GameMode = 'day';

  private readonly raycaster = new THREE.Raycaster();
  private readonly screenCenter = new THREE.Vector2(0, 0);

  // 第一人称简易武器模型与枪口闪光
  private readonly weaponGroup = new THREE.Group();
  private readonly weaponVisuals = new THREE.Group();
  private readonly muzzleFlashMesh: THREE.Mesh;
  private readonly muzzleLight: THREE.PointLight;
  private readonly baseWeaponPos = new THREE.Vector3(0.28, -0.26, -0.52);

  private fireCooldown = 0;
  private muzzleFlashTimer = 0;
  private recoilOffset = 0;

  private readonly onMouseDownHandler: (e: MouseEvent) => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    zombieManager: ZombieManager,
    sfx: SoundEffects,
    callbacks: WeaponCallbacks
  ) {
    this.camera = camera;
    this.zombieManager = zombieManager;
    this.sfx = sfx;
    this.callbacks = callbacks;

    this.raycaster.far = WEAPON_CONFIG.MAX_RANGE;

    // 构建战术手枪/微冲第一人称模型（深色哑光金属滑套 + 握把 + 战术导轨手电 + 夜光瞄具）
    this.weaponGroup.position.copy(this.baseWeaponPos);
    this.weaponGroup.add(this.weaponVisuals);

    const slideMat = new THREE.MeshStandardMaterial({
      color: 0x1e232b,
      roughness: 0.36,
      metalness: 0.78,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x13161b,
      roughness: 0.68,
      metalness: 0.25,
    });
    const barrelMat = new THREE.MeshStandardMaterial({
      color: 0x0d1014,
      metalness: 0.9,
      roughness: 0.22,
    });
    const sightMat = new THREE.MeshBasicMaterial({ color: 0x52ffb8 });

    // 上滑套（细长利落，不再是粗大方块）
    const slide = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.062, 0.34), slideMat);
    slide.position.set(0, 0.015, 0);
    this.weaponVisuals.add(slide);

    // 下机匣与战术导轨
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.036, 0.29), frameMat);
    frame.position.set(0, -0.028, 0.01);
    this.weaponVisuals.add(frame);

    // 倾斜握把
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.13, 0.068), frameMat);
    grip.position.set(0, -0.095, 0.11);
    grip.rotation.x = 0.26;
    this.weaponVisuals.add(grip);

    // 枪管与消焰制退器
    const barrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.014, 0.016, 0.12, 10),
      barrelMat
    );
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.015, -0.22);
    this.weaponVisuals.add(barrel);

    // 枪管下方挂装战术强光灯筒
    const tacLight = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.016, 0.09, 10),
      slideMat
    );
    tacLight.rotation.x = Math.PI / 2;
    tacLight.position.set(0, -0.028, -0.14);
    this.weaponVisuals.add(tacLight);

    // 三点式氚光夜视准星（微弱绿光辅助瞄准）
    const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.014, 0.012), sightMat);
    frontSight.position.set(0, 0.052, -0.15);
    this.weaponVisuals.add(frontSight);
    const rearSightL = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.012, 0.012), sightMat);
    rearSightL.position.set(-0.014, 0.05, 0.14);
    this.weaponVisuals.add(rearSightL);
    const rearSightR = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.012, 0.012), sightMat);
    rearSightR.position.set(0.014, 0.05, 0.14);
    this.weaponVisuals.add(rearSightR);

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
    this.weaponVisuals.add(this.muzzleFlashMesh);

    // 枪口灯挂在始终可见的父组，昼夜只切换枪模和灯光强度，保持着色器的光源数量一致。
    this.muzzleLight = new THREE.PointLight(0xffb703, 0, 12, 2);
    this.muzzleLight.position.set(0, 0.05, -0.5);
    this.muzzleLight.visible = true;
    this.weaponGroup.add(this.muzzleLight);

    this.weaponVisuals.visible = false;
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
    this.weaponVisuals.visible = mode === 'night';
    if (mode !== 'night') {
      this.muzzleFlashMesh.visible = false;
      this.muzzleLight.intensity = 0;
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
        this.muzzleLight.intensity = 0;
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
    this.sfx.playGunshot();

    // 从屏幕中心发出射线，同时检测存活僵尸与建筑，避免隔墙击中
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
        const groundY = this.zombieManager.getZombieGroundY(zombieId);
        const hitHeight = firstHit.point.y - groundY;
        const isHeadshot = hitHeight >= WEAPON_CONFIG.HEADSHOT_HEIGHT_THRESHOLD;
        const damage = isHeadshot
          ? WEAPON_CONFIG.DAMAGE * WEAPON_CONFIG.HEADSHOT_MULTIPLIER
          : WEAPON_CONFIG.DAMAGE;

        const result = this.zombieManager.damageZombie(
          zombieId,
          damage,
          firstHit.point,
          this.raycaster.ray.direction,
          isHeadshot
        );

        if (result.hit) {
          this.sfx.playHit(result.isHeadshot);
          if (result.killed) {
            this.sfx.playKill();
          }
        }

        this.callbacks.onShotResult(result);
        return;
      }
    }

    this.callbacks.onShotResult({
      hit: false,
      killed: false,
      isHeadshot: false,
      damage: 0,
      kills: this.zombieManager.killCount,
    });
  }

  private triggerMuzzleFeedback(): void {
    this.muzzleFlashTimer = 0.06;
    this.muzzleFlashMesh.visible = true;
    this.muzzleFlashMesh.rotation.z = Math.random() * Math.PI * 2;
    const scale = 0.85 + Math.random() * 0.5;
    this.muzzleFlashMesh.scale.set(scale, scale, scale);
    this.muzzleLight.intensity = 18;
    this.recoilOffset = 0.09;
  }

  public dispose(): void {
    window.removeEventListener('mousedown', this.onMouseDownHandler);
    this.camera.remove(this.weaponGroup);
  }
}

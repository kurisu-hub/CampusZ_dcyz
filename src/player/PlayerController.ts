import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';
import { CAMPUS_CONFIG, PLAYER_CONFIG } from '../config';
import type { ColliderBox, GameMode } from '../types';

export interface PlayerCallbacks {
  onLock: () => void;
  onUnlock: () => void;
  onToggleModeKey: () => void;
  onToggleFlashlight?: (isOn: boolean) => void;
}

/**
 * 第一人称玩家控制器：
 * - PointerLockControls 鼠标视角旋转与 ESC 解锁暂停
 * - WASD 移动、Shift 奔跑、Space 跳跃
 * - 分轴 AABB 滑动碰撞检测（建筑与围墙均不可穿墙）
 * - 黑夜模式随镜头照射的手电筒（SpotLight）
 */
export class PlayerController {
  public readonly controls: PointerLockControls;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: PlayerCallbacks;

  private colliders: ColliderBox[] = [];
  private readonly keys = new Set<string>();

  private verticalVelocity = 0;
  private isGrounded = true;

  public health: number = PLAYER_CONFIG.MAX_HEALTH;
  public readonly maxHealth: number = PLAYER_CONFIG.MAX_HEALTH;

  // 黑夜手电筒与近身补光
  private readonly flashlight: THREE.SpotLight;
  private readonly flashlightTarget: THREE.Object3D;
  private readonly nightNearLight: THREE.PointLight;
  private flashlightDesiredOn = true;
  private currentMode: GameMode = 'day';

  // 复用的临时向量，避免每帧分配垃圾对象
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly moveDir = new THREE.Vector3();
  private readonly tempPlayerBox = new THREE.Box3();
  private readonly tempMin = new THREE.Vector3();
  private readonly tempMax = new THREE.Vector3();

  private readonly onKeyDownHandler: (e: KeyboardEvent) => void;
  private readonly onKeyUpHandler: (e: KeyboardEvent) => void;

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    callbacks: PlayerCallbacks
  ) {
    this.camera = camera;
    this.callbacks = callbacks;
    this.controls = new PointerLockControls(camera, domElement);

    this.controls.addEventListener('lock', () => {
      this.callbacks.onLock();
    });

    this.controls.addEventListener('unlock', () => {
      // 解锁时清空按键状态，防止恢复时角色自动漂移
      this.keys.clear();
      this.callbacks.onUnlock();
    });

    // 手电筒挂载到相机，始终跟随第一人称视角照射
    this.flashlight = new THREE.SpotLight(0xfff4d6, 95, 52, Math.PI / 5.2, 0.42, 1.35);
    this.flashlight.position.set(0.22, -0.18, -0.15);
    this.flashlight.castShadow = true;
    this.flashlight.shadow.mapSize.width = 1024;
    this.flashlight.shadow.mapSize.height = 1024;
    this.flashlight.shadow.camera.near = 0.4;
    this.flashlight.shadow.camera.far = 55;

    this.flashlightTarget = new THREE.Object3D();
    this.flashlightTarget.position.set(0, -0.05, -10);
    this.camera.add(this.flashlight);
    this.camera.add(this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;

    // 极微弱的近身环境补光，避免黑夜紧贴墙面时完全漆黑
    this.nightNearLight = new THREE.PointLight(0x4b6a9c, 1.4, 8, 2);
    this.nightNearLight.position.set(0, 0, 0);
    this.camera.add(this.nightNearLight);

    this.setMode('day');
    this.resetPosition();

    this.onKeyDownHandler = (e: KeyboardEvent) => this.handleKeyDown(e);
    this.onKeyUpHandler = (e: KeyboardEvent) => this.handleKeyUp(e);
    window.addEventListener('keydown', this.onKeyDownHandler);
    window.addEventListener('keyup', this.onKeyUpHandler);
  }

  public setColliders(colliders: ColliderBox[]): void {
    this.colliders = colliders;
  }

  public get isLocked(): boolean {
    return this.controls.isLocked;
  }

  public get isFlashlightActive(): boolean {
    return this.currentMode === 'night' && this.flashlightDesiredOn;
  }

  public get position(): THREE.Vector3 {
    return this.camera.position;
  }

  public lock(): void {
    if (!this.controls.isLocked) {
      this.controls.lock();
    }
  }

  public unlock(): void {
    if (this.controls.isLocked) {
      this.controls.unlock();
    }
  }

  public setMode(mode: GameMode): void {
    this.currentMode = mode;
    if (mode === 'night') {
      this.flashlightDesiredOn = true;
    }
    this.updateFlashlightState();
  }

  public reset(): void {
    this.health = this.maxHealth;
    this.keys.clear();
    this.resetPosition();
  }

  public resetPosition(): void {
    const { x, y, z } = PLAYER_CONFIG.SPAWN_POSITION;
    this.camera.position.set(x, y, z);
    // 初始朝向北方（主教学楼方向）
    this.camera.rotation.set(0, 0, 0, 'YXZ');
    this.verticalVelocity = 0;
    this.isGrounded = true;
  }

  public takeDamage(amount: number): boolean {
    if (this.health <= 0) return true;
    this.health = Math.max(0, this.health - amount);
    return this.health <= 0;
  }

  public update(delta: number): void {
    if (!this.controls.isLocked) return;

    // 限制单帧最大 delta，防止切屏回来穿透建筑
    const dt = Math.min(delta, 0.05);

    // 计算水平前向与右向
    this.camera.getWorldDirection(this.forward);
    this.forward.y = 0;
    if (this.forward.lengthSq() > 0.0001) {
      this.forward.normalize();
    } else {
      this.forward.set(0, 0, -1);
    }
    this.right.crossVectors(this.forward, THREE.Object3D.DEFAULT_UP).normalize();

    this.moveDir.set(0, 0, 0);
    if (this.keys.has('KeyW')) this.moveDir.add(this.forward);
    if (this.keys.has('KeyS')) this.moveDir.sub(this.forward);
    if (this.keys.has('KeyD')) this.moveDir.add(this.right);
    if (this.keys.has('KeyA')) this.moveDir.sub(this.right);

    const isSprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const speed = isSprinting ? PLAYER_CONFIG.SPRINT_SPEED : PLAYER_CONFIG.WALK_SPEED;

    if (this.moveDir.lengthSq() > 0) {
      this.moveDir.normalize().multiplyScalar(speed * dt);
      this.moveWithCollision(this.moveDir.x, this.moveDir.z);
    }

    // 跳跃与重力更新
    if (!this.isGrounded || this.verticalVelocity !== 0) {
      this.verticalVelocity -= PLAYER_CONFIG.GRAVITY * dt;
      this.camera.position.y += this.verticalVelocity * dt;

      if (this.camera.position.y <= PLAYER_CONFIG.EYE_HEIGHT) {
        this.camera.position.y = PLAYER_CONFIG.EYE_HEIGHT;
        this.verticalVelocity = 0;
        this.isGrounded = true;
      }
    }
  }

  private moveWithCollision(dx: number, dz: number): void {
    const pos = this.camera.position;
    const limit = CAMPUS_CONFIG.HALF_WORLD - 1.0;

    // 分别检测 X 轴与 Z 轴移动，实现贴墙顺滑滑动而不卡死
    const nextX = THREE.MathUtils.clamp(pos.x + dx, -limit, limit);
    if (!this.collidesAt(nextX, pos.y, pos.z)) {
      pos.x = nextX;
    }

    const nextZ = THREE.MathUtils.clamp(pos.z + dz, -limit, limit);
    if (!this.collidesAt(pos.x, pos.y, nextZ)) {
      pos.z = nextZ;
    }
  }

  private collidesAt(x: number, eyeY: number, z: number): boolean {
    const r = PLAYER_CONFIG.RADIUS;
    const feetY = eyeY - PLAYER_CONFIG.EYE_HEIGHT;

    this.tempMin.set(x - r, feetY + 0.1, z - r);
    this.tempMax.set(x + r, feetY + PLAYER_CONFIG.BODY_HEIGHT, z + r);
    this.tempPlayerBox.set(this.tempMin, this.tempMax);

    for (let i = 0; i < this.colliders.length; i++) {
      if (this.tempPlayerBox.intersectsBox(this.colliders[i].box)) {
        return true;
      }
    }
    return false;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.repeat) return;

    // 按 M 键随时切换白天/黑夜模式
    if (e.code === 'KeyM') {
      this.callbacks.onToggleModeKey();
      return;
    }

    // 黑夜模式下按 F 键可开关手电筒
    if (e.code === 'KeyF' && this.currentMode === 'night') {
      this.flashlightDesiredOn = !this.flashlightDesiredOn;
      this.updateFlashlightState();
      this.callbacks.onToggleFlashlight?.(this.flashlightDesiredOn);
      return;
    }

    if (!this.controls.isLocked) return;

    this.keys.add(e.code);

    if (e.code === 'Space' && this.isGrounded) {
      this.verticalVelocity = PLAYER_CONFIG.JUMP_SPEED;
      this.isGrounded = false;
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private updateFlashlightState(): void {
    const isNight = this.currentMode === 'night';
    this.flashlight.visible = isNight && this.flashlightDesiredOn;
    this.nightNearLight.visible = isNight;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownHandler);
    window.removeEventListener('keyup', this.onKeyUpHandler);
    this.controls.dispose();
  }
}

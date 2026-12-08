import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';
import { CAMPUS_CONFIG, PLAYER_CONFIG } from '../config';
import type { ColliderBox, GameMode } from '../types';
import { CampusCollision, MAX_STEP_HEIGHT } from './CampusCollision';

export interface PlayerCallbacks {
  onLock: (usesDragLook: boolean) => void;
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

  private collision = new CampusCollision([]);
  private readonly keys = new Set<string>();

  private verticalVelocity = 0;
  private isGrounded = true;

  public health: number = PLAYER_CONFIG.MAX_HEALTH;
  public readonly maxHealth: number = PLAYER_CONFIG.MAX_HEALTH;

  // 黑夜手电筒、体积光束与近身补光
  private readonly flashlight: THREE.SpotLight;
  private readonly flashlightTarget: THREE.Object3D;
  private readonly flashlightBeamCone: THREE.Mesh;
  private readonly nightNearLight: THREE.PointLight;
  private flashlightDesiredOn = true;
  private flashlightShadowAge = 0;
  private flashlightShadowDirty = true;
  private readonly lastFlashlightShadowPosition = new THREE.Vector3();
  private readonly lastFlashlightShadowRotation = new THREE.Quaternion();
  private currentMode: GameMode = 'day';

  // 复用的临时向量，避免每帧分配垃圾对象
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly moveDir = new THREE.Vector3();

  private readonly onKeyDownHandler: (e: KeyboardEvent) => void;
  private readonly onKeyUpHandler: (e: KeyboardEvent) => void;
  private readonly onPointerLockErrorHandler: () => void;
  private readonly onMouseMoveFallbackHandler: (e: MouseEvent) => void;
  private readonly onMouseDownFallbackHandler: (e: MouseEvent) => void;
  private readonly onMouseUpFallbackHandler: () => void;
  private readonly domElement: HTMLElement;

  // 当浏览器/内嵌网页禁用 Pointer Lock 时，自动启用平滑拖拽视角降级模式
  private pointerLockPending = false;
  private fallbackActive = false;
  private isDraggingView = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private readonly fallbackEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(
    camera: THREE.PerspectiveCamera,
    domElement: HTMLElement,
    callbacks: PlayerCallbacks
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.callbacks = callbacks;
    this.controls = new PointerLockControls(camera, domElement);

    this.controls.addEventListener('lock', () => {
      this.pointerLockPending = false;
      this.fallbackActive = false;
      this.callbacks.onLock(false);
    });

    this.controls.addEventListener('unlock', () => {
      // 解锁时清空按键状态，防止恢复时角色自动漂移
      this.keys.clear();
      this.fallbackActive = false;
      this.callbacks.onUnlock();
    });

    this.onPointerLockErrorHandler = () => {
      if (this.pointerLockPending) this.activateFallbackLook();
    };
    document.addEventListener('pointerlockerror', this.onPointerLockErrorHandler);

    this.onMouseDownFallbackHandler = (e: MouseEvent) => {
      if (!this.fallbackActive || e.button !== 0) return;
      this.isDraggingView = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    };
    this.onMouseUpFallbackHandler = () => {
      this.isDraggingView = false;
    };
    this.onMouseMoveFallbackHandler = (e: MouseEvent) => {
      if (!this.fallbackActive || !this.isDraggingView) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.fallbackEuler.setFromQuaternion(this.camera.quaternion);
      this.fallbackEuler.y -= dx * 0.0025;
      this.fallbackEuler.x = THREE.MathUtils.clamp(
        this.fallbackEuler.x - dy * 0.0025,
        -Math.PI * 0.46,
        Math.PI * 0.46
      );
      this.camera.quaternion.setFromEuler(this.fallbackEuler);
    };
    domElement.addEventListener('mousedown', this.onMouseDownFallbackHandler);
    window.addEventListener('mouseup', this.onMouseUpFallbackHandler);
    window.addEventListener('mousemove', this.onMouseMoveFallbackHandler);

    // 手电筒永久保持 visible=true（通过 intensity=0/145 切换），避免切换黑夜或按 F 时触发全场景 Shader 重编译
    this.flashlight = new THREE.SpotLight(0xfff1d4, 0, 72, Math.PI / 4.8, 0.52, 1.3);
    this.flashlight.position.set(0.24, -0.18, -0.15);
    this.flashlight.castShadow = true;
    this.flashlight.shadow.mapSize.width = 512;
    this.flashlight.shadow.mapSize.height = 512;
    this.flashlight.shadow.camera.near = 0.4;
    this.flashlight.shadow.camera.far = 65;
    this.flashlight.shadow.bias = -0.0005;
    this.flashlight.shadow.autoUpdate = false;
    // 启动时初始化阴影贴图，进入夜晚后再由手电筒自己的刷新节奏更新。
    this.flashlight.shadow.needsUpdate = true;

    this.flashlightTarget = new THREE.Object3D();
    this.flashlightTarget.position.set(0, -0.04, -12);
    this.camera.add(this.flashlight);
    this.camera.add(this.flashlightTarget);
    this.flashlight.target = this.flashlightTarget;

    // 手电筒空气微雾体积光束（参考 Saltline 菲涅尔衰减光锥）
    const beamGeo = new THREE.ConeGeometry(2.6, 14, 18, 1, true);
    beamGeo.translate(0, -7, 0);
    beamGeo.rotateX(Math.PI / 2);
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xffe9c2) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mv.xyz;
          vNormalView = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vNormalView;
        varying vec3 vViewPos;
        varying vec2 vUv;
        uniform vec3 uColor;
        void main() {
          float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewPos))), 2.2);
          float distFade = smoothstep(0.0, 0.9, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
          float a = fresnel * distFade * 0.055;
          gl_FragColor = vec4(uColor * a, a);
        }
      `,
    });
    this.flashlightBeamCone = new THREE.Mesh(beamGeo, beamMat);
    this.flashlightBeamCone.position.set(0.24, -0.18, -0.25);
    this.camera.add(this.flashlightBeamCone);

    // 极微弱的近身环境补光（同样通过 intensity 切换避免改光源数）
    this.nightNearLight = new THREE.PointLight(0x5273a8, 0, 10, 1.8);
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
    this.collision = new CampusCollision(colliders);
  }

  public get isLocked(): boolean {
    return this.controls.isLocked || this.fallbackActive;
  }

  public get isFlashlightActive(): boolean {
    return this.currentMode === 'night' && this.flashlightDesiredOn;
  }

  /** 视角移动或有动态遮挡时，以最多每秒 24 次的频率刷新手电筒阴影。 */
  public scheduleFlashlightShadow(delta: number, hasMovingCasters: boolean): boolean {
    if (!this.isFlashlightActive) return false;
    this.flashlightShadowAge += delta;
    const moved = this.camera.position.distanceToSquared(this.lastFlashlightShadowPosition) > 0.0225
      || Math.abs(this.camera.quaternion.dot(this.lastFlashlightShadowRotation)) < 0.9999;
    if (!this.flashlightShadowDirty
      && (this.flashlightShadowAge < 1 / 24 || (!moved && !hasMovingCasters))) return false;

    this.lastFlashlightShadowPosition.copy(this.camera.position);
    this.lastFlashlightShadowRotation.copy(this.camera.quaternion);
    this.flashlightShadowDirty = false;
    this.flashlightShadowAge = 0;
    this.flashlight.shadow.needsUpdate = true;
    return true;
  }

  public get position(): THREE.Vector3 {
    return this.camera.position;
  }

  /** 请求锁定光标，API 缺失或请求被拒绝时立即改用拖拽视角。 */
  public lock(): void {
    if (this.isLocked || this.pointerLockPending) return;
    if (typeof this.domElement.requestPointerLock !== 'function') {
      this.activateFallbackLook();
      return;
    }

    this.pointerLockPending = true;
    try {
      // 较旧的浏览器返回 void，失败时由 pointerlockerror 处理。
      void this.domElement.requestPointerLock()?.catch(this.onPointerLockErrorHandler);
    } catch {
      this.onPointerLockErrorHandler();
    }
  }

  private activateFallbackLook(): void {
    if (this.fallbackActive) return;
    this.pointerLockPending = false;
    this.fallbackActive = true;
    this.isDraggingView = false;
    this.callbacks.onLock(true);
  }

  public unlock(): void {
    if (this.controls.isLocked) {
      this.controls.unlock();
    } else if (this.fallbackActive) {
      this.fallbackActive = false;
      this.isDraggingView = false;
      this.keys.clear();
      this.callbacks.onUnlock();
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
    if (!this.isLocked) return;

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

    this.updateHeight(dt);
  }

  private moveWithCollision(dx: number, dz: number): void {
    const pos = this.camera.position;
    const limitX = CAMPUS_CONFIG.HALF_WORLD_X - 1.0;
    const limitZ = CAMPUS_CONFIG.HALF_WORLD_Z - 1.0;

    // 分别检测 X 轴与 Z 轴移动，实现贴墙顺滑滑动而不卡死
    if (dx !== 0) {
      this.tryHorizontalMove(THREE.MathUtils.clamp(pos.x + dx, -limitX, limitX), pos.z);
    }
    if (dz !== 0) {
      this.tryHorizontalMove(pos.x, THREE.MathUtils.clamp(pos.z + dz, -limitZ, limitZ));
    }
  }

  /** 落地时先尝试迈上相邻踏面，再检查新高度是否会顶到墙或天花板。 */
  private tryHorizontalMove(x: number, z: number): void {
    const pos = this.camera.position;
    let feet = pos.y - PLAYER_CONFIG.EYE_HEIGHT;
    if (this.isGrounded) {
      const step = this.collision.groundAt(x, z, feet + MAX_STEP_HEIGHT, PLAYER_CONFIG.RADIUS);
      feet = Math.max(feet, step);
    }
    if (!this.collision.isBlocked(x, z, feet, PLAYER_CONFIG.RADIUS, PLAYER_CONFIG.BODY_HEIGHT)) {
      pos.set(x, feet + PLAYER_CONFIG.EYE_HEIGHT, z);
    }
  }

  /** 跳跃和走下台阶都用当前脚下的楼板高度落地，上升时检测顶面。 */
  private updateHeight(dt: number): void {
    const pos = this.camera.position;
    const feet = pos.y - PLAYER_CONFIG.EYE_HEIGHT;
    const radius = PLAYER_CONFIG.RADIUS;
    const ground = this.collision.groundAt(pos.x, pos.z, feet + 0.02, radius);
    if (this.verticalVelocity <= 0 && feet <= ground + 0.02) {
      pos.y = ground + PLAYER_CONFIG.EYE_HEIGHT;
      this.verticalVelocity = 0;
      this.isGrounded = true;
      return;
    }

    let next = feet + this.verticalVelocity * dt - 0.5 * PLAYER_CONFIG.GRAVITY * dt * dt;
    this.verticalVelocity -= PLAYER_CONFIG.GRAVITY * dt;
    this.isGrounded = false;
    if (next > feet) {
      const body = PLAYER_CONFIG.BODY_HEIGHT;
      const ceiling = this.collision.ceilingAt(pos.x, pos.z, feet + body, next + body, radius);
      if (Number.isFinite(ceiling)) {
        next = Math.max(feet, ceiling - body);
        this.verticalVelocity = 0;
      }
    } else if (next <= ground) {
      next = ground;
      this.verticalVelocity = 0;
      this.isGrounded = true;
    }
    pos.y = next + PLAYER_CONFIG.EYE_HEIGHT;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.code === 'Space' && this.isLocked) {
      e.preventDefault();
      if (!e.repeat && this.isGrounded) {
        this.verticalVelocity = PLAYER_CONFIG.JUMP_SPEED;
        this.isGrounded = false;
      }
      return;
    }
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

    // ESC 在降级拖拽模式下也可呼出暂停菜单
    if (e.code === 'Escape' && this.fallbackActive) {
      this.unlock();
      return;
    }

    if (!this.isLocked) return;

    this.keys.add(e.code);

  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private updateFlashlightState(): void {
    const isNight = this.currentMode === 'night';
    const showBeam = isNight && this.flashlightDesiredOn;
    if (showBeam && this.flashlight.intensity === 0) this.flashlightShadowDirty = true;
    this.flashlight.intensity = showBeam ? 145 : 0;
    this.flashlightBeamCone.visible = showBeam;
    this.nightNearLight.intensity = isNight ? 2.2 : 0;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownHandler);
    window.removeEventListener('keyup', this.onKeyUpHandler);
    document.removeEventListener('pointerlockerror', this.onPointerLockErrorHandler);
    this.domElement.removeEventListener('mousedown', this.onMouseDownFallbackHandler);
    window.removeEventListener('mouseup', this.onMouseUpFallbackHandler);
    window.removeEventListener('mousemove', this.onMouseMoveFallbackHandler);
    this.controls.dispose();
  }
}

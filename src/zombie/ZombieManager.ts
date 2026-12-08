import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { CAMPUS_CONFIG, ZOMBIE_CONFIG } from '../config';
import type { ColliderBox, GameMode, ZombieState } from '../types';
import { CampusCollision, MAX_STEP_HEIGHT } from '../player/CampusCollision';
import { DamageNumbers } from './DamageNumbers';

interface ZombieMaterialRecord {
  material: THREE.Material;
  origColor: THREE.Color | null;
  origEmissive: THREE.Color | null;
  origEmissiveIntensity: number;
  origTransparent: boolean;
  origOpacity: number;
}

interface ZombieTemplate {
  scene: THREE.Object3D;
  scaleFactor: number;
  yOffset: number;
  clips: {
    run: THREE.AnimationClip | null;
    attack: THREE.AnimationClip | null;
    death: THREE.AnimationClip | null;
  };
}

interface ZombieEntity {
  id: number;
  group: THREE.Group;
  modelRoot: THREE.Object3D;
  hitboxMesh: THREE.Mesh;
  materials: ZombieMaterialRecord[];
  mixer: THREE.AnimationMixer | null;
  actions: {
    run: THREE.AnimationAction | null;
    attack: THREE.AnimationAction | null;
    death: THREE.AnimationAction | null;
  };
  currentAction: THREE.AnimationAction | null;
  state: ZombieState;
  isFallbackCapsule: boolean;
  hpBarBg: THREE.Mesh;
  hpBarFill: THREE.Mesh;
  hp: number;
  maxHp: number;
  speed: number;
  attackCooldown: number;
  hitFlashTimer: number;
  deathTimer: number;
  bobPhase: number;
  strafeSign: number;
  stuckTimer: number;
}

export interface ZombieHitResult {
  hit: boolean;
  killed: boolean;
  isHeadshot: boolean;
  damage: number;
  kills: number;
}

export interface WaveEvent {
  type: 'start' | 'clear';
  wave: number;
  total: number;
  nextWave?: number;
}

export interface ZombieModelLoadResult {
  loaded: boolean;
  clipNames: string[];
  warning?: string;
}

/**
 * 僵尸与波次系统管理器（仅在黑夜模式启用）：
 * - 使用 GLTFLoader + DRACOLoader 预加载 public/models/zombie.glb，并通过 SkeletonUtils.clone 独立实例化
 * - 每只僵尸拥有独立状态机（Run -> Attack -> Death），死亡播放一次不循环，2 秒后淡出移除
 * - 若暂未放入 zombie.glb，自动回退至胶囊占位模型，所有状态机/波次/飘字逻辑保持可用
 * - 内置波次递增系统（波次人数、移动速度、刷新频率逐波升级）
 */
export class ZombieManager {
  private readonly root = new THREE.Group();
  private readonly zombies: ZombieEntity[] = [];
  private readonly damageNumbers: DamageNumbers;
  private collision = new CampusCollision([]);

  private readonly gltfLoader: GLTFLoader;
  private readonly dracoLoader: DRACOLoader;
  private template: ZombieTemplate | null = null;

  private nextId = 1;
  private mode: GameMode = 'day';
  private kills = 0;

  // 波次系统状态
  private wave = 1;
  private waveTotal: number = ZOMBIE_CONFIG.BASE_WAVE_COUNT;
  private waveSpawned = 0;
  private waveKilled = 0;
  private waveBreakTimer = 0;
  private spawnTimer = 0;
  private hasAnnouncedFirstWave = false;

  // 共享几何体与材质（碰撞射线框、血条、回退胶囊）
  private readonly hitboxGeo = new THREE.CapsuleGeometry(0.46, 0.92, 4, 8);
  private readonly hitboxMat = new THREE.MeshBasicMaterial({ visible: false });
  private readonly fallbackBodyGeo = new THREE.CapsuleGeometry(0.4, 1.0, 4, 8);
  private readonly eyeGeo = new THREE.SphereGeometry(0.055, 6, 6);
  private readonly eyeMat = new THREE.MeshBasicMaterial({ color: 0xffe066 });
  private readonly hpBgGeo = new THREE.PlaneGeometry(0.95, 0.11);
  private readonly hpBgMat = new THREE.MeshBasicMaterial({
    color: 0x16181d,
    side: THREE.DoubleSide,
  });
  private readonly hpFillGeo = new THREE.PlaneGeometry(0.9, 0.07);

  private readonly tempDir = new THREE.Vector3();
  private readonly tempHitPos = new THREE.Vector3();

  private onWaveEvent?: (event: WaveEvent) => void;

  constructor(scene: THREE.Scene, onWaveEvent?: (event: WaveEvent) => void) {
    this.root.name = 'ZombiesRoot';
    scene.add(this.root);
    this.damageNumbers = new DamageNumbers(scene);
    this.onWaveEvent = onWaveEvent;

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(CAMPUS_CONFIG.DRACO_DECODER_PATH);

    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);
  }

  /**
   * 预加载 Mixamo 导出的骨骼动画模型 public/models/zombie.glb
   */
  public async preloadModel(): Promise<ZombieModelLoadResult> {
    try {
      const gltf = await this.gltfLoader.loadAsync(ZOMBIE_CONFIG.MODEL_PATH);
      const sceneRoot = gltf.scene;
      sceneRoot.updateMatrixWorld(true);

      // 计算原始包围盒，自动归一化角色高度到 ~1.82 米并确保脚底贴地 (Y = 0)
      const box = new THREE.Box3().setFromObject(sceneRoot);
      const size = new THREE.Vector3();
      box.getSize(size);

      let scaleFactor = 1.0;
      if (size.y > 0.001 && (size.y < 1.1 || size.y > 2.5)) {
        scaleFactor = ZOMBIE_CONFIG.TARGET_HEIGHT / size.y;
      }
      const yOffset = Number.isFinite(box.min.y) ? -box.min.y * scaleFactor : 0;

      const clips = gltf.animations ?? [];
      const runClip = this.findAnimationClip(clips, ZOMBIE_CONFIG.ANIM_NAMES.RUN, ['run', 'walk', 'chase']);
      const attackClip = this.findAnimationClip(clips, ZOMBIE_CONFIG.ANIM_NAMES.ATTACK, ['attack', 'bite', 'punch', 'hit']);
      const deathClip = this.findAnimationClip(clips, ZOMBIE_CONFIG.ANIM_NAMES.DEATH, ['death', 'die', 'dying', 'dead']);

      this.template = {
        scene: sceneRoot,
        scaleFactor,
        yOffset,
        clips: {
          run: runClip,
          attack: attackClip,
          death: deathClip,
        },
      };

      const clipNames = clips.map((c) => c.name);
      console.info(
        `[ZombieManager] 已加载骨骼僵尸模型 (${ZOMBIE_CONFIG.MODEL_PATH})，缩放=${scaleFactor.toFixed(3)}，动画片段:`,
        clipNames
      );

      return { loaded: true, clipNames };
    } catch (err) {
      console.warn(
        `[ZombieManager] 未能加载 ${ZOMBIE_CONFIG.MODEL_PATH}，将使用胶囊占位僵尸（放入模型后刷新即可自动切换）。`,
        err
      );
      this.template = null;
      return {
        loaded: false,
        clipNames: [],
        warning: `未找到 ${ZOMBIE_CONFIG.MODEL_PATH}，当前使用占位僵尸模型`,
      };
    }
  }

  private findAnimationClip(
    clips: THREE.AnimationClip[],
    exactName: string,
    fallbackKeywords: string[]
  ): THREE.AnimationClip | null {
    // 1. 精确匹配（忽略大小写）
    const exactLower = exactName.toLowerCase();
    const exact = clips.find((c) => c.name.toLowerCase() === exactLower);
    if (exact) return exact;

    // 2. 包含关键词匹配（兼容 Blender 导出的 "Armature|Run" / "mixamo.com|Run" 等命名）
    for (const kw of fallbackKeywords) {
      const matched = clips.find((c) => c.name.toLowerCase().includes(kw));
      if (matched) return matched;
    }

    return null;
  }

  public setColliders(colliders: ColliderBox[]): void {
    this.collision = new CampusCollision(colliders);
  }

  /** 在启动遮罩后渲染一次真实蒙皮和阴影，返回移除预热模型及骨骼 GPU 数据的函数。 */
  public addRenderWarmup(position: THREE.Vector3): (() => void) | undefined {
    if (!this.template) return undefined;

    const model = SkeletonUtils.clone(this.template.scene);
    model.position.set(position.x, this.template.yOffset, position.z);
    model.scale.setScalar(this.template.scaleFactor);
    model.rotation.y = ZOMBIE_CONFIG.MODEL_YAW_OFFSET;
    const skeletons = new Set<THREE.Skeleton>();
    model.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;
      if (obj instanceof THREE.SkinnedMesh) skeletons.add(obj.skeleton);
    });
    this.root.add(model);
    return () => {
      this.root.remove(model);
      for (const skeleton of skeletons) skeleton.dispose();
    };
  }

  public get killCount(): number {
    return this.kills;
  }

  public get activeCount(): number {
    let count = 0;
    for (let i = 0; i < this.zombies.length; i++) {
      if (this.zombies[i].state !== 'death') count += 1;
    }
    return count;
  }

  public get currentWave(): number {
    return this.wave;
  }

  public get currentWaveTotal(): number {
    return this.waveTotal;
  }

  public get remainingInWave(): number {
    return Math.max(0, this.waveTotal - this.waveKilled);
  }

  public setMode(mode: GameMode): void {
    this.mode = mode;
    if (mode === 'day') {
      this.clearZombies();
      this.damageNumbers.clear();
      // 切回白天清场后，将已刷数量回退到已击杀数量，避免再切回黑夜时波次卡住
      this.waveSpawned = this.waveKilled;
    } else {
      if (!this.hasAnnouncedFirstWave) {
        this.startWave(1, true);
      } else {
        this.spawnTimer = this.getCurrentSpawnInterval() * 0.6;
      }
    }
  }

  public reset(): void {
    this.clearZombies();
    this.damageNumbers.clear();
    this.kills = 0;
    this.hasAnnouncedFirstWave = false;
    this.startWave(1, this.mode === 'night');
  }

  /**
   * 仅返回存活僵尸的隐藏射线检测框，死亡僵尸不再挡住后续子弹
   */
  public getHitTargets(): THREE.Object3D[] {
    const targets: THREE.Object3D[] = [];
    for (let i = 0; i < this.zombies.length; i++) {
      const z = this.zombies[i];
      if (z.state !== 'death') {
        targets.push(z.hitboxMesh);
      }
    }
    return targets;
  }

  public update(
    delta: number,
    playerPos: THREE.Vector3,
    isActive: boolean,
    onPlayerAttacked: (damage: number) => void
  ): void {
    const dt = Math.min(delta, 0.05);
    this.damageNumbers.update(dt);

    if (this.mode !== 'night' || !isActive) return;

    // 1. 波次间歇倒计时与自动进入下一波
    if (this.waveBreakTimer > 0) {
      this.waveBreakTimer -= dt;
      if (this.waveBreakTimer <= 0) {
        this.startWave(this.wave + 1, true);
      }
    } else if (this.waveSpawned < this.waveTotal) {
      // 本波次持续按间隔刷怪，直到本波次全部刷出
      this.spawnTimer += dt;
      const interval = this.getCurrentSpawnInterval();
      const maxConcurrent = this.getMaxConcurrentZombies();
      if (this.spawnTimer >= interval && this.activeCount < maxConcurrent) {
        this.spawnTimer = 0;
        if (this.trySpawnZombie(playerPos)) {
          this.waveSpawned += 1;
        }
      }
    }

    // 2. 更新所有僵尸的状态机、骨骼动画、移动、攻击与死亡淡出
    for (let i = this.zombies.length - 1; i >= 0; i--) {
      const z = this.zombies[i];

      // 更新独立骨骼动画混合器
      if (z.mixer) {
        z.mixer.update(dt);
      }

      // 更新受击闪红恢复
      if (z.hitFlashTimer > 0) {
        z.hitFlashTimer -= dt;
        if (z.hitFlashTimer <= 0 && z.state !== 'death') {
          this.restoreMaterials(z);
        }
      }

      // === 死亡状态（播放 Death 动画一次 -> 2 秒后淡出移除） ===
      if (z.state === 'death') {
        z.deathTimer += dt;

        // 占位胶囊模型的简易倒地动画
        if (z.isFallbackCapsule) {
          const fallT = Math.min(1, z.deathTimer / 0.45);
          z.modelRoot.rotation.x = -fallT * (Math.PI * 0.48);
          z.modelRoot.position.y = THREE.MathUtils.lerp(0, -0.35, fallT);
        }

        // 2 秒后开始淡出材质透明度
        if (z.deathTimer >= ZOMBIE_CONFIG.DEATH_FADE_DELAY) {
          const fadeElapsed = z.deathTimer - ZOMBIE_CONFIG.DEATH_FADE_DELAY;
          const fadeRatio = 1 - fadeElapsed / ZOMBIE_CONFIG.DEATH_FADE_DURATION;

          if (fadeRatio <= 0) {
            this.removeZombieAt(i);
            continue;
          }
          this.setZombieOpacity(z, Math.max(0, fadeRatio));
        }
        continue;
      }

      // === 存活状态：计算与玩家距离 ===
      const dx = playerPos.x - z.group.position.x;
      const dz = playerPos.z - z.group.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.001) {
        const targetYaw = Math.atan2(dx, dz);
        // 平滑转向玩家
        z.group.rotation.y = this.lerpAngle(z.group.rotation.y, targetYaw, Math.min(1, dt * 10));
      }

      // 状态切换：<= 1.8m 进入 Attack，> 2.2m 切回 Run
      if (z.state === 'run' && dist <= ZOMBIE_CONFIG.ATTACK_RANGE) {
        this.transitionState(z, 'attack');
      } else if (z.state === 'attack' && dist > ZOMBIE_CONFIG.ATTACK_EXIT_RANGE) {
        this.transitionState(z, 'run');
      }

      // 攻击冷却递减
      if (z.attackCooldown > 0) {
        z.attackCooldown -= dt;
      }

      if (z.state === 'run') {
        this.updateRunMovement(z, i, dx, dz, dist, dt);
      } else if (z.state === 'attack') {
        if (z.isFallbackCapsule) {
          // 占位胶囊攻击前倾小动作
          z.bobPhase += dt * 10;
          z.modelRoot.rotation.x = Math.sin(z.bobPhase) * 0.22;
        }
        if (dist <= ZOMBIE_CONFIG.ATTACK_RANGE + 0.15 && z.attackCooldown <= 0) {
          z.attackCooldown = ZOMBIE_CONFIG.ATTACK_COOLDOWN;
          onPlayerAttacked(ZOMBIE_CONFIG.ATTACK_DAMAGE);
        }
      }

      // 头顶血条面向玩家
      if (z.hpBarBg.visible) {
        z.hpBarBg.lookAt(playerPos.x, z.group.position.y + 2.15, playerPos.z);
      }
    }
  }

  /**
   * 对指定僵尸造成伤害（带受击闪红、3D 伤害飘字、击退与死亡状态切换）
   */
  public damageZombie(
    zombieId: number,
    baseDamage: number,
    hitPoint?: THREE.Vector3,
    knockbackDir?: THREE.Vector3,
    isHeadshot = false
  ): ZombieHitResult {
    const idx = this.zombies.findIndex((z) => z.id === zombieId);
    if (idx === -1) {
      return { hit: false, killed: false, isHeadshot: false, damage: 0, kills: this.kills };
    }

    const zombie = this.zombies[idx];
    if (zombie.state === 'death') {
      return { hit: false, killed: false, isHeadshot: false, damage: 0, kills: this.kills };
    }

    const finalDamage = Math.round(baseDamage);
    zombie.hp = Math.max(0, zombie.hp - finalDamage);

    // 1. 弹出 3D 伤害飘字
    if (hitPoint) {
      this.damageNumbers.spawn(hitPoint, finalDamage, isHeadshot);
    } else {
      this.tempHitPos.set(
        zombie.group.position.x,
        zombie.group.position.y + 1.55,
        zombie.group.position.z
      );
      this.damageNumbers.spawn(this.tempHitPos, finalDamage, isHeadshot);
    }

    // 2. 受击闪红效果
    this.applyHitFlashRed(zombie);

    // 3. 轻微击退
    if (knockbackDir) {
      this.tempDir.copy(knockbackDir).setY(0).normalize();
      this.moveZombieWithCollision(zombie, this.tempDir.x * 0.32, this.tempDir.z * 0.32);
    }

    // 4. 更新头顶血条
    const hpRatio = zombie.hp / zombie.maxHp;
    zombie.hpBarBg.visible = true;
    zombie.hpBarFill.scale.x = Math.max(0.001, hpRatio);
    zombie.hpBarFill.position.x = -0.45 * (1 - hpRatio);

    // 5. 血量归零 -> 进入 Death 状态（只播放一次 Death 动画，2 秒后淡出移除）
    if (zombie.hp <= 0) {
      this.kills += 1;
      this.waveKilled += 1;
      this.transitionState(zombie, 'death');

      // 检查当前波次是否已全部消灭
      if (this.waveKilled >= this.waveTotal && this.waveBreakTimer <= 0) {
        this.waveBreakTimer = ZOMBIE_CONFIG.WAVE_BREAK_SECONDS;
        this.onWaveEvent?.({
          type: 'clear',
          wave: this.wave,
          total: this.waveTotal,
          nextWave: this.wave + 1,
        });
      }

      return {
        hit: true,
        killed: true,
        isHeadshot,
        damage: finalDamage,
        kills: this.kills,
      };
    }

    return {
      hit: true,
      killed: false,
      isHeadshot,
      damage: finalDamage,
      kills: this.kills,
    };
  }

  public getZombieGroundY(zombieId: number): number {
    const z = this.zombies.find((item) => item.id === zombieId);
    return z ? z.group.position.y : 0;
  }

  private startWave(waveNum: number, announce: boolean): void {
    this.wave = waveNum;
    this.waveTotal =
      ZOMBIE_CONFIG.BASE_WAVE_COUNT +
      (waveNum - 1) * ZOMBIE_CONFIG.COUNT_INCREASE_PER_WAVE;
    this.waveSpawned = 0;
    this.waveKilled = 0;
    this.waveBreakTimer = 0;
    this.spawnTimer = this.getCurrentSpawnInterval() * 0.65;

    if (announce) {
      this.hasAnnouncedFirstWave = true;
      this.onWaveEvent?.({
        type: 'start',
        wave: this.wave,
        total: this.waveTotal,
      });
    }
  }

  private getCurrentSpawnInterval(): number {
    return Math.max(
      ZOMBIE_CONFIG.MIN_SPAWN_INTERVAL,
      ZOMBIE_CONFIG.BASE_SPAWN_INTERVAL - (this.wave - 1) * 0.16
    );
  }

  private getMaxConcurrentZombies(): number {
    return Math.min(
      ZOMBIE_CONFIG.MAX_CONCURRENT_CAP,
      ZOMBIE_CONFIG.MAX_CONCURRENT_BASE + (this.wave - 1) * 2
    );
  }

  private getWaveZombieSpeed(): number {
    const bonus = (this.wave - 1) * ZOMBIE_CONFIG.SPEED_INCREASE_PER_WAVE;
    const minSpd = Math.min(ZOMBIE_CONFIG.MAX_SPEED_CAP - 0.6, ZOMBIE_CONFIG.BASE_MIN_SPEED + bonus);
    const maxSpd = Math.min(ZOMBIE_CONFIG.MAX_SPEED_CAP, ZOMBIE_CONFIG.BASE_MAX_SPEED + bonus);
    return THREE.MathUtils.lerp(minSpd, maxSpd, Math.random());
  }

  private updateRunMovement(
    z: ZombieEntity,
    selfIdx: number,
    dx: number,
    dz: number,
    dist: number,
    dt: number
  ): void {
    if (dist <= 0.001) return;

    const dirX = dx / dist;
    const dirZ = dz / dist;

    let moveX = dirX * z.speed * dt;
    let moveZ = dirZ * z.speed * dt;

    // 僵尸群体轻微分离，避免扎堆重叠
    for (let j = 0; j < this.zombies.length; j++) {
      if (selfIdx === j) continue;
      const other = this.zombies[j];
      if (other.state === 'death') continue;
      const ox = z.group.position.x - other.group.position.x;
      const oz = z.group.position.z - other.group.position.z;
      const oDistSq = ox * ox + oz * oz;
      if (oDistSq > 0.0001 && oDistSq < 1.35) {
        const oDist = Math.sqrt(oDistSq);
        const push = (1.16 - oDist) * 2.4 * dt;
        moveX += (ox / oDist) * push;
        moveZ += (oz / oDist) * push;
      }
    }

    const prevX = z.group.position.x;
    const prevZ = z.group.position.z;
    this.moveZombieWithCollision(z, moveX, moveZ);

    // 基础障碍绕行：如果正面顶到建筑角落几乎没有前进，尝试沿垂直方向侧移绕开
    const movedDist = Math.hypot(z.group.position.x - prevX, z.group.position.z - prevZ);
    if (movedDist < z.speed * dt * 0.25) {
      z.stuckTimer += dt;
      if (z.stuckTimer > 1.2) {
        z.strafeSign *= -1;
        z.stuckTimer = 0;
      }
      const perpX = -dirZ * z.strafeSign * z.speed * 0.78 * dt;
      const perpZ = dirX * z.strafeSign * z.speed * 0.78 * dt;
      this.moveZombieWithCollision(z, perpX, perpZ);
    } else {
      z.stuckTimer = Math.max(0, z.stuckTimer - dt * 2);
    }

    // 仅占位胶囊需要简易上下起伏动作；真实骨骼模型由 Run 动画驱动
    if (z.isFallbackCapsule) {
      z.bobPhase += dt * z.speed * 2.8;
      z.modelRoot.position.y = Math.abs(Math.sin(z.bobPhase)) * 0.09;
      z.modelRoot.rotation.x = 0;
    }
  }

  private transitionState(z: ZombieEntity, nextState: ZombieState): void {
    if (z.state === nextState) return;
    z.state = nextState;

    if (nextState === 'run') {
      this.playAction(z, z.actions.run, true, 0.2);
    } else if (nextState === 'attack') {
      // 刚进入攻击范围时留短促前摇，避免瞬间掉血
      z.attackCooldown = Math.min(z.attackCooldown, 0.35);
      this.playAction(z, z.actions.attack, true, 0.18);
    } else if (nextState === 'death') {
      z.deathTimer = 0;
      z.hpBarBg.visible = false;
      this.restoreMaterials(z);
      this.playAction(z, z.actions.death, false, 0.12);
    }
  }

  private playAction(
    z: ZombieEntity,
    nextAction: THREE.AnimationAction | null,
    loop: boolean,
    fadeDuration: number
  ): void {
    if (!nextAction) return;

    nextAction.reset();
    if (loop) {
      nextAction.setLoop(THREE.LoopRepeat, Infinity);
      nextAction.clampWhenFinished = false;
    } else {
      // Death 动画只播放一次，不循环并停留在倒地最后一帧
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
    }
    nextAction.enabled = true;
    nextAction.setEffectiveTimeScale(1);
    nextAction.setEffectiveWeight(1);

    if (z.currentAction && z.currentAction !== nextAction) {
      nextAction.play();
      z.currentAction.crossFadeTo(nextAction, fadeDuration, false);
    } else {
      nextAction.fadeIn(fadeDuration).play();
    }
    z.currentAction = nextAction;
  }

  private trySpawnZombie(playerPos: THREE.Vector3): boolean {
    const limitX = CAMPUS_CONFIG.HALF_WORLD_X - 3.5;
    const limitZ = CAMPUS_CONFIG.HALF_WORLD_Z - 3.5;

    for (let attempt = 0; attempt < 20; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = THREE.MathUtils.lerp(
        ZOMBIE_CONFIG.MIN_SPAWN_DIST,
        ZOMBIE_CONFIG.MAX_SPAWN_DIST,
        Math.random()
      );
      const sx = playerPos.x + Math.cos(angle) * dist;
      const sz = playerPos.z + Math.sin(angle) * dist;

      if (Math.abs(sx) > limitX || Math.abs(sz) > limitZ) continue;
      if (this.collision.isBlocked(sx, sz, 0, ZOMBIE_CONFIG.RADIUS, 1.8)) continue;

      this.spawnZombieAt(sx, sz);
      return true;
    }
    return false;
  }

  private spawnZombieAt(x: number, z: number): void {
    const id = this.nextId++;
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    // 统一隐藏射线命中框（不渲染像素但参与 Raycaster 检测，保证骨骼动画期间命中极其顺滑）
    const hitboxMesh = new THREE.Mesh(this.hitboxGeo, this.hitboxMat);
    hitboxMesh.position.y = 0.92;
    hitboxMesh.userData.zombieId = id;
    group.add(hitboxMesh);

    let modelRoot: THREE.Object3D;
    let materials: ZombieMaterialRecord[] = [];
    let mixer: THREE.AnimationMixer | null = null;
    let runAction: THREE.AnimationAction | null = null;
    let attackAction: THREE.AnimationAction | null = null;
    let deathAction: THREE.AnimationAction | null = null;
    let isFallbackCapsule = false;

    if (this.template) {
      // 使用 SkeletonUtils.clone 独立克隆骨骼与蒙皮网格，避免多个实例共享同一骨架姿态
      const clonedModel = SkeletonUtils.clone(this.template.scene);
      clonedModel.scale.setScalar(this.template.scaleFactor);
      clonedModel.position.y = this.template.yOffset;
      clonedModel.rotation.y = ZOMBIE_CONFIG.MODEL_YAW_OFFSET;

      materials = this.cloneAndCollectMaterials(clonedModel, id);
      modelRoot = clonedModel;
      group.add(modelRoot);

      // 每只僵尸创建专属 AnimationMixer
      mixer = new THREE.AnimationMixer(clonedModel);
      if (this.template.clips.run) {
        runAction = mixer.clipAction(this.template.clips.run);
      }
      if (this.template.clips.attack) {
        attackAction = mixer.clipAction(this.template.clips.attack);
      }
      if (this.template.clips.death) {
        deathAction = mixer.clipAction(this.template.clips.death);
      }
    } else {
      // 回退：红色胶囊占位僵尸
      isFallbackCapsule = true;
      const fallbackGroup = new THREE.Group();

      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0xd62828,
        emissive: 0x3a0606,
        emissiveIntensity: 0.6,
        roughness: 0.65,
        metalness: 0.05,
      });

      const bodyMesh = new THREE.Mesh(this.fallbackBodyGeo, bodyMat);
      bodyMesh.position.y = 0.92;
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      bodyMesh.userData.zombieId = id;
      fallbackGroup.add(bodyMesh);

      const leftEye = new THREE.Mesh(this.eyeGeo, this.eyeMat);
      leftEye.position.set(-0.14, 1.42, 0.35);
      fallbackGroup.add(leftEye);

      const rightEye = new THREE.Mesh(this.eyeGeo, this.eyeMat);
      rightEye.position.set(0.14, 1.42, 0.35);
      fallbackGroup.add(rightEye);

      materials.push({
        material: bodyMat,
        origColor: bodyMat.color.clone(),
        origEmissive: bodyMat.emissive.clone(),
        origEmissiveIntensity: bodyMat.emissiveIntensity,
        origTransparent: bodyMat.transparent,
        origOpacity: bodyMat.opacity,
      });

      modelRoot = fallbackGroup;
      group.add(modelRoot);
    }

    // 头顶血条（受伤后显示，死亡后隐藏）
    const hpBarBg = new THREE.Mesh(this.hpBgGeo, this.hpBgMat);
    hpBarBg.position.set(0, 2.15, 0);
    hpBarBg.visible = false;

    const hpFillMat = new THREE.MeshBasicMaterial({
      color: 0xff4d4f,
      side: THREE.DoubleSide,
    });
    const hpBarFill = new THREE.Mesh(this.hpFillGeo, hpFillMat);
    hpBarFill.position.set(0, 0, 0.01);
    hpBarBg.add(hpBarFill);
    group.add(hpBarBg);

    this.root.add(group);

    const speed = this.getWaveZombieSpeed();
    const zombie: ZombieEntity = {
      id,
      group,
      modelRoot,
      hitboxMesh,
      materials,
      mixer,
      actions: {
        run: runAction,
        attack: attackAction,
        death: deathAction,
      },
      currentAction: null,
      state: 'run',
      isFallbackCapsule,
      hpBarBg,
      hpBarFill,
      hp: ZOMBIE_CONFIG.MAX_HEALTH,
      maxHp: ZOMBIE_CONFIG.MAX_HEALTH,
      speed,
      attackCooldown: 0.35,
      hitFlashTimer: 0,
      deathTimer: 0,
      bobPhase: Math.random() * Math.PI * 2,
      strafeSign: Math.random() < 0.5 ? -1 : 1,
      stuckTimer: 0,
    };

    // 刷新后默认播放 Run 动画，并错开起始相位避免同屏僵尸动作完全同步
    if (runAction) {
      this.playAction(zombie, runAction, true, 0.15);
      const duration = runAction.getClip().duration;
      if (duration > 0) {
        runAction.time = Math.random() * duration;
      }
      // 奔跑动画播放速度随僵尸移速微调，减少滑步感
      runAction.setEffectiveTimeScale(THREE.MathUtils.clamp(speed / 3.4, 0.85, 1.75));
    }

    this.zombies.push(zombie);
  }

  /**
   * 深度克隆当前僵尸实例的所有材质，使受击闪红与死亡淡出互不干扰
   */
  private cloneAndCollectMaterials(root: THREE.Object3D, zombieId: number): ZombieMaterialRecord[] {
    const records: ZombieMaterialRecord[] = [];
    const clonedMap = new Map<THREE.Material, THREE.Material>();

    const registerMaterial = (orig: THREE.Material): THREE.Material => {
      const existing = clonedMap.get(orig);
      if (existing) return existing;

      const cloned = orig.clone();
      clonedMap.set(orig, cloned);

      const std = cloned as THREE.MeshStandardMaterial;
      records.push({
        material: cloned,
        origColor: std.color ? std.color.clone() : null,
        origEmissive: std.emissive ? std.emissive.clone() : null,
        origEmissiveIntensity: typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 1,
        origTransparent: cloned.transparent,
        origOpacity: cloned.opacity,
      });
      return cloned;
    };

    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      // 防止骨骼动画导致包围球错位而被错误视锥剔除
      obj.frustumCulled = false;
      obj.userData.zombieId = zombieId;

      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => registerMaterial(m));
      } else if (obj.material) {
        obj.material = registerMaterial(obj.material);
      }
    });

    return records;
  }

  private applyHitFlashRed(z: ZombieEntity): void {
    z.hitFlashTimer = 0.15;
    for (let i = 0; i < z.materials.length; i++) {
      const rec = z.materials[i];
      const mat = rec.material as THREE.MeshStandardMaterial;
      if (mat.emissive) {
        mat.emissive.setHex(0xff1e1e);
        mat.emissiveIntensity = 1.65;
      } else if (mat.color) {
        mat.color.setHex(0xff3b3b);
      }
    }
  }

  private restoreMaterials(z: ZombieEntity): void {
    for (let i = 0; i < z.materials.length; i++) {
      const rec = z.materials[i];
      const mat = rec.material as THREE.MeshStandardMaterial;
      if (mat.color && rec.origColor) {
        mat.color.copy(rec.origColor);
      }
      if (mat.emissive && rec.origEmissive) {
        mat.emissive.copy(rec.origEmissive);
        mat.emissiveIntensity = rec.origEmissiveIntensity;
      }
    }
  }

  private setZombieOpacity(z: ZombieEntity, opacity: number): void {
    for (let i = 0; i < z.materials.length; i++) {
      const rec = z.materials[i];
      rec.material.transparent = true;
      rec.material.opacity = rec.origOpacity * opacity;
      rec.material.depthWrite = opacity > 0.5;
    }
  }

  private moveZombieWithCollision(zombie: ZombieEntity, dx: number, dz: number): void {
    const pos = zombie.group.position;
    const limitX = CAMPUS_CONFIG.HALF_WORLD_X - 1.2;
    const limitZ = CAMPUS_CONFIG.HALF_WORLD_Z - 1.2;

    const nextX = THREE.MathUtils.clamp(pos.x + dx, -limitX, limitX);
    this.tryGroundMove(pos, nextX, pos.z);
    const nextZ = THREE.MathUtils.clamp(pos.z + dz, -limitZ, limitZ);
    this.tryGroundMove(pos, pos.x, nextZ);
  }

  /** 僵尸沿同一组踏面追踪玩家，命中框和动画随脚下高度移动。 */
  private tryGroundMove(pos: THREE.Vector3, x: number, z: number): void {
    const r = ZOMBIE_CONFIG.RADIUS;
    const feet = this.collision.groundAt(x, z, pos.y + MAX_STEP_HEIGHT, r);
    if (!this.collision.isBlocked(x, z, feet, r, 1.8)) pos.set(x, feet, z);
  }

  private lerpAngle(current: number, target: number, alpha: number): number {
    let diff = (target - current + Math.PI) % (Math.PI * 2) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return current + diff * alpha;
  }

  private removeZombieAt(idx: number): void {
    const [removed] = this.zombies.splice(idx, 1);
    if (!removed) return;

    if (removed.mixer) {
      removed.mixer.stopAllAction();
      removed.mixer.uncacheRoot(removed.modelRoot);
    }

    this.root.remove(removed.group);

    for (const rec of removed.materials) {
      rec.material.dispose();
    }
    (removed.hpBarFill.material as THREE.Material).dispose();
  }

  private clearZombies(): void {
    while (this.zombies.length > 0) {
      this.removeZombieAt(this.zombies.length - 1);
    }
  }

  public dispose(): void {
    this.clearZombies();
    this.damageNumbers.dispose();
    this.dracoLoader.dispose();
    this.hitboxGeo.dispose();
    this.hitboxMat.dispose();
    this.fallbackBodyGeo.dispose();
    this.eyeGeo.dispose();
    this.eyeMat.dispose();
    this.hpBgGeo.dispose();
    this.hpBgMat.dispose();
    this.hpFillGeo.dispose();
  }
}

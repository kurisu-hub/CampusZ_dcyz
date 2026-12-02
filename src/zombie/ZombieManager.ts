import * as THREE from 'three';
import { CAMPUS_CONFIG, ZOMBIE_CONFIG } from '../config';
import type { ColliderBox, GameMode } from '../types';

interface ZombieEntity {
  id: number;
  group: THREE.Group;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  hpBarBg: THREE.Mesh;
  hpBarFill: THREE.Mesh;
  hp: number;
  maxHp: number;
  speed: number;
  attackCooldown: number;
  hitFlashTimer: number;
  bobPhase: number;
}

export interface ZombieHitResult {
  hit: boolean;
  killed: boolean;
  kills: number;
}

/**
 * 僵尸系统管理器（仅在黑夜模式启用）：
 * - 在远处安全区域定时刷新红色胶囊占位僵尸
 * - 追踪玩家移动并规避建筑碰撞盒
 * - 管理僵尸血量、受击闪烁反馈、击杀计数与近战伤害
 */
export class ZombieManager {
  private readonly root = new THREE.Group();
  private readonly zombies: ZombieEntity[] = [];
  private colliders: ColliderBox[] = [];

  private nextId = 1;
  private spawnTimer = 0;
  private kills = 0;
  private mode: GameMode = 'day';

  // 共享几何体以降低内存开销
  private readonly bodyGeo = new THREE.CapsuleGeometry(0.4, 1.0, 4, 8);
  private readonly eyeGeo = new THREE.SphereGeometry(0.055, 6, 6);
  private readonly eyeMat = new THREE.MeshBasicMaterial({ color: 0xffe066 });
  private readonly hpBgGeo = new THREE.PlaneGeometry(0.9, 0.1);
  private readonly hpBgMat = new THREE.MeshBasicMaterial({
    color: 0x1a1a1a,
    side: THREE.DoubleSide,
  });
  private readonly hpFillGeo = new THREE.PlaneGeometry(0.86, 0.065);

  private readonly tempBox = new THREE.Box3();
  private readonly tempMin = new THREE.Vector3();
  private readonly tempMax = new THREE.Vector3();
  private readonly tempDir = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.root.name = 'ZombiesRoot';
    scene.add(this.root);
  }

  public setColliders(colliders: ColliderBox[]): void {
    this.colliders = colliders;
  }

  public get killCount(): number {
    return this.kills;
  }

  public get activeCount(): number {
    return this.zombies.length;
  }

  public setMode(mode: GameMode): void {
    this.mode = mode;
    if (mode === 'day') {
      this.clearZombies();
    } else {
      // 刚切入黑夜时更快刷出第一批僵尸，提升节奏感
      this.spawnTimer = ZOMBIE_CONFIG.SPAWN_INTERVAL * 0.6;
    }
  }

  public reset(): void {
    this.clearZombies();
    this.kills = 0;
    this.spawnTimer = ZOMBIE_CONFIG.SPAWN_INTERVAL * 0.6;
  }

  public getHitTargets(): THREE.Object3D[] {
    return this.zombies.map((z) => z.bodyMesh);
  }

  public update(
    delta: number,
    playerPos: THREE.Vector3,
    isActive: boolean,
    onPlayerAttacked: (damage: number) => void
  ): void {
    if (this.mode !== 'night' || !isActive) return;

    const dt = Math.min(delta, 0.05);

    // 定时在远处刷新僵尸
    this.spawnTimer += dt;
    if (
      this.spawnTimer >= ZOMBIE_CONFIG.SPAWN_INTERVAL &&
      this.zombies.length < ZOMBIE_CONFIG.MAX_ACTIVE
    ) {
      this.spawnTimer = 0;
      this.trySpawnZombie(playerPos);
    }

    // 更新所有活跃僵尸的移动、碰撞、动画与攻击
    for (let i = 0; i < this.zombies.length; i++) {
      const z = this.zombies[i];

      // 受击闪烁恢复
      if (z.hitFlashTimer > 0) {
        z.hitFlashTimer -= dt;
        if (z.hitFlashTimer <= 0) {
          z.bodyMat.emissive.setHex(0x3a0606);
          z.bodyMat.emissiveIntensity = 0.6;
        }
      }

      // 朝向玩家方向
      const dx = playerPos.x - z.group.position.x;
      const dz = playerPos.z - z.group.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.001) {
        const dirX = dx / dist;
        const dirZ = dz / dist;

        // 面向玩家
        z.group.rotation.y = Math.atan2(dirX, dirZ);

        // 距离大于攻击范围时持续追击
        if (dist > ZOMBIE_CONFIG.ATTACK_RANGE * 0.85) {
          let moveX = dirX * z.speed * dt;
          let moveZ = dirZ * z.speed * dt;

          // 与其他僵尸轻微分离，避免全部叠成一个点
          for (let j = 0; j < this.zombies.length; j++) {
            if (i === j) continue;
            const other = this.zombies[j];
            const ox = z.group.position.x - other.group.position.x;
            const oz = z.group.position.z - other.group.position.z;
            const oDistSq = ox * ox + oz * oz;
            if (oDistSq > 0.0001 && oDistSq < 1.1) {
              const oDist = Math.sqrt(oDistSq);
              const push = (1.05 - oDist) * 2.2 * dt;
              moveX += (ox / oDist) * push;
              moveZ += (oz / oDist) * push;
            }
          }

          this.moveZombieWithCollision(z, moveX, moveZ);

          // 行走起伏动画
          z.bobPhase += dt * z.speed * 2.8;
          z.group.position.y = Math.abs(Math.sin(z.bobPhase)) * 0.09;
        }
      }

      // 血条面向玩家
      z.hpBarBg.lookAt(playerPos.x, z.group.position.y + 2.15, playerPos.z);

      // 近战攻击判定
      if (z.attackCooldown > 0) {
        z.attackCooldown -= dt;
      }
      if (dist <= ZOMBIE_CONFIG.ATTACK_RANGE && z.attackCooldown <= 0) {
        z.attackCooldown = ZOMBIE_CONFIG.ATTACK_COOLDOWN;
        onPlayerAttacked(ZOMBIE_CONFIG.ATTACK_DAMAGE);
      }
    }
  }

  public damageZombie(
    zombieId: number,
    damage: number,
    knockbackDir?: THREE.Vector3
  ): ZombieHitResult {
    const idx = this.zombies.findIndex((z) => z.id === zombieId);
    if (idx === -1) {
      return { hit: false, killed: false, kills: this.kills };
    }

    const zombie = this.zombies[idx];
    zombie.hp = Math.max(0, zombie.hp - damage);

    // 受击发光反馈
    zombie.hitFlashTimer = 0.12;
    zombie.bodyMat.emissive.setHex(0xff9f43);
    zombie.bodyMat.emissiveIntensity = 1.4;

    // 轻微击退
    if (knockbackDir) {
      this.tempDir.copy(knockbackDir).setY(0).normalize();
      this.moveZombieWithCollision(zombie, this.tempDir.x * 0.35, this.tempDir.z * 0.35);
    }

    // 更新头顶血条
    const hpRatio = zombie.hp / zombie.maxHp;
    zombie.hpBarBg.visible = true;
    zombie.hpBarFill.scale.x = Math.max(0.001, hpRatio);
    zombie.hpBarFill.position.x = -0.43 * (1 - hpRatio);

    if (zombie.hp <= 0) {
      this.removeZombieAt(idx);
      this.kills += 1;
      return { hit: true, killed: true, kills: this.kills };
    }

    return { hit: true, killed: false, kills: this.kills };
  }

  private trySpawnZombie(playerPos: THREE.Vector3): void {
    const limit = CAMPUS_CONFIG.HALF_WORLD - 3.0;

    for (let attempt = 0; attempt < 16; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = THREE.MathUtils.lerp(
        ZOMBIE_CONFIG.MIN_SPAWN_DIST,
        ZOMBIE_CONFIG.MAX_SPAWN_DIST,
        Math.random()
      );
      const sx = playerPos.x + Math.cos(angle) * dist;
      const sz = playerPos.z + Math.sin(angle) * dist;

      if (Math.abs(sx) > limit || Math.abs(sz) > limit) continue;
      if (this.collidesAt(sx, sz)) continue;

      this.spawnZombieAt(sx, sz);
      return;
    }
  }

  private spawnZombieAt(x: number, z: number): void {
    const id = this.nextId++;
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xd62828,
      emissive: 0x3a0606,
      emissiveIntensity: 0.6,
      roughness: 0.65,
      metalness: 0.05,
    });

    const bodyMesh = new THREE.Mesh(this.bodyGeo, bodyMat);
    bodyMesh.position.y = 0.92;
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyMesh.userData.zombieId = id;
    group.add(bodyMesh);

    // 发光双眼，便于在黑夜雾效中辨识朝向
    const leftEye = new THREE.Mesh(this.eyeGeo, this.eyeMat);
    leftEye.position.set(-0.14, 1.42, 0.35);
    group.add(leftEye);

    const rightEye = new THREE.Mesh(this.eyeGeo, this.eyeMat);
    rightEye.position.set(0.14, 1.42, 0.35);
    group.add(rightEye);

    // 简易头顶血条（受伤后显示）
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

    const speed = THREE.MathUtils.lerp(
      ZOMBIE_CONFIG.MIN_SPEED,
      ZOMBIE_CONFIG.MAX_SPEED,
      Math.random()
    );

    this.zombies.push({
      id,
      group,
      bodyMesh,
      bodyMat,
      hpBarBg,
      hpBarFill,
      hp: ZOMBIE_CONFIG.MAX_HEALTH,
      maxHp: ZOMBIE_CONFIG.MAX_HEALTH,
      speed,
      attackCooldown: 0.3,
      hitFlashTimer: 0,
      bobPhase: Math.random() * Math.PI * 2,
    });
  }

  private moveZombieWithCollision(zombie: ZombieEntity, dx: number, dz: number): void {
    const pos = zombie.group.position;
    const limit = CAMPUS_CONFIG.HALF_WORLD - 1.2;

    const nextX = THREE.MathUtils.clamp(pos.x + dx, -limit, limit);
    if (!this.collidesAt(nextX, pos.z)) {
      pos.x = nextX;
    }

    const nextZ = THREE.MathUtils.clamp(pos.z + dz, -limit, limit);
    if (!this.collidesAt(pos.x, nextZ)) {
      pos.z = nextZ;
    }
  }

  private collidesAt(x: number, z: number): boolean {
    const r = ZOMBIE_CONFIG.RADIUS;
    this.tempMin.set(x - r, 0.1, z - r);
    this.tempMax.set(x + r, 1.8, z + r);
    this.tempBox.set(this.tempMin, this.tempMax);

    for (let i = 0; i < this.colliders.length; i++) {
      if (this.tempBox.intersectsBox(this.colliders[i].box)) {
        return true;
      }
    }
    return false;
  }

  private removeZombieAt(idx: number): void {
    const [removed] = this.zombies.splice(idx, 1);
    if (!removed) return;
    this.root.remove(removed.group);
    removed.bodyMat.dispose();
    (removed.hpBarFill.material as THREE.Material).dispose();
  }

  private clearZombies(): void {
    while (this.zombies.length > 0) {
      this.removeZombieAt(this.zombies.length - 1);
    }
  }

  public dispose(): void {
    this.clearZombies();
    this.bodyGeo.dispose();
    this.eyeGeo.dispose();
    this.eyeMat.dispose();
    this.hpBgGeo.dispose();
    this.hpBgMat.dispose();
    this.hpFillGeo.dispose();
  }
}

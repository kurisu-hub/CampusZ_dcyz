import './style.css';
import * as THREE from 'three';
import { MEMORY_POINTS } from './config';
import { CampusScene } from './scene/CampusScene';
import { ProceduralPBR } from './scene/ProceduralPBR';
import { CampusBuilder } from './scene/CampusBuilder';
import { VegetationSystem } from './scene/VegetationSystem';
import { MemoryPoints } from './scene/MemoryPoints';
import { PlayerController } from './player/PlayerController';
import { ZombieManager } from './zombie/ZombieManager';
import { WeaponSystem } from './zombie/WeaponSystem';
import { SoundEffects } from './zombie/SoundEffects';
import { HudManager } from './ui/HudManager';
import type { GameMode, MemoryPointData } from './types';

async function bootstrap(): Promise<void> {
  const canvasContainer = document.getElementById('canvas-container');
  const hudRoot = document.getElementById('hud-root');
  if (!canvasContainer || !hudRoot) {
    throw new Error('缺少必要的页面挂载容器 #canvas-container 或 #hud-root');
  }

  let currentMode: GameMode = 'day';
  let isPaused = true;
  let isGameOver = false;
  let activeMemory: MemoryPointData | null = null;

  // 1. 初始化场景、相机、AgX 渲染管线与大气天空
  const campusScene = new CampusScene(canvasContainer);

  // 2. 初始化全套程序化 512x512 PBR 纹理库与雨夜湿滑/积水着⾊器参数
  const pbr = new ProceduralPBR(campusScene.renderer);

  // 3. Web Audio 战斗音效器
  const sfx = new SoundEffects();

  // 4. 僵尸管理器（带波次回调）
  let hud!: HudManager;
  const zombieManager = new ZombieManager(campusScene.scene, (event) => {
    if (!hud) return;
    if (event.type === 'start') {
      sfx.playWaveStart();
      hud.showWaveBanner(
        `第 ${event.wave} 波来袭`,
        `本波共有 ${event.total} 只僵尸，注意利用建筑掩体！`
      );
    } else if (event.type === 'clear') {
      hud.showWaveBanner(
        `第 ${event.wave} 波已清空！`,
        `稍作整备，第 ${event.nextWave ?? event.wave + 1} 波即将来袭…`,
        2800
      );
    }
    syncHud();
  });

  // 5. 并行加载校园建筑模型（自动注入 PBR 贴图与世界 UV）与骨骼动画僵尸模型
  const campusBuilder = new CampusBuilder(pbr);
  const [buildResult, zombieModelResult] = await Promise.all([
    campusBuilder.buildCampus(campusScene.scene),
    zombieManager.preloadModel(),
  ]);
  zombieManager.setColliders(buildResult.colliders);

  // 6. 构建高精分枝树林、摇曳草丛与随风飘扬的布料校旗
  const vegetation = new VegetationSystem(campusScene.scene, pbr);

  // 7. 白天回忆打卡点
  const memoryPoints = new MemoryPoints(campusScene.scene, MEMORY_POINTS);

  // 8. 第一人称玩家控制器 + 碰撞 + 手电筒
  const player = new PlayerController(
    campusScene.camera,
    campusScene.renderer.domElement,
    {
      onLock: () => {
        if (!isGameOver) {
          isPaused = false;
          syncHud();
        }
      },
      onUnlock: () => {
        if (!isGameOver) {
          isPaused = true;
          syncHud();
        }
      },
      onToggleModeKey: () => {
        if (!isGameOver) {
          toggleMode();
        }
      },
      onToggleFlashlight: (isOn) => {
        hud.showToast(isOn ? '🔦 手电筒已开启' : '🔦 手电筒已关闭', 1400);
        syncHud();
      },
    }
  );
  player.setColliders(buildResult.colliders);

  // 9. 黑夜射击系统（含 Web Audio 枪声/命中音效 & 爆头检测）
  const weaponSystem = new WeaponSystem(campusScene.camera, zombieManager, sfx, {
    canFire: () => player.isLocked && !isPaused && !isGameOver,
    onShotResult: (result) => {
      if (result.hit) {
        hud.flashHitMarker(result.killed || result.isHeadshot);
      }
      syncHud();
    },
  });
  weaponSystem.setEnvironmentMeshes(buildResult.environmentMeshes);

  // 10. HUD 界面
  hud = new HudManager(hudRoot, {
    onResume: () => {
      if (!isGameOver) {
        player.lock();
      }
    },
    onToggleMode: () => {
      toggleMode();
    },
    onRestart: () => {
      restartGame();
    },
  });

  function applyMode(mode: GameMode): void {
    currentMode = mode;
    campusScene.applyMode(mode);
    campusBuilder.applyModeVisuals(mode);
    vegetation.setMode(mode);
    memoryPoints.setMode(mode);
    player.setMode(mode);
    zombieManager.setMode(mode);
    weaponSystem.setMode(mode);

    if (mode === 'day') {
      isGameOver = false;
      player.health = player.maxHealth;
    } else {
      activeMemory = null;
    }

    syncHud();
  }

  function toggleMode(): void {
    const nextMode: GameMode = currentMode === 'day' ? 'night' : 'day';
    applyMode(nextMode);
    hud.showToast(
      nextMode === 'night'
        ? '🌙 已切换至【黑夜·校园打僵尸模式】—— 左键射击，瞄准头部可触发暴击！'
        : '☀️ 已切换至【白天·回忆母校模式】—— 靠近金色光环查看回忆卡片'
    );
  }

  function restartGame(): void {
    isGameOver = false;
    player.reset();
    zombieManager.reset();
    applyMode(currentMode);
    player.lock();
    hud.showToast('已重置校园状态与波次', 1600);
  }

  function syncHud(): void {
    hud.update({
      mode: currentMode,
      isPaused,
      isGameOver,
      health: player.health,
      maxHealth: player.maxHealth,
      kills: zombieManager.killCount,
      activeZombies: zombieManager.activeCount,
      wave: zombieManager.currentWave,
      remainingInWave: zombieManager.remainingInWave,
      waveTotal: zombieManager.currentWaveTotal,
      flashlightOn: player.isFlashlightActive,
      activeMemory,
    });
  }

  // 初始模式应用与全场景着色器预热（消除首次切换黑夜模式卡顿）
  applyMode('day');
  campusScene.prewarmShaders();
  if (buildResult.warning) {
    hud.showToast(buildResult.warning, 4200);
  } else if (zombieModelResult.loaded) {
    hud.showToast('已就绪：高精校园 PBR 场景与骨骼僵尸已加载', 2600);
  } else if (zombieModelResult.warning) {
    hud.showToast(zombieModelResult.warning, 3600);
  }

  // 主渲染循环
  const clock = new THREE.Clock();

  function animate(): void {
    requestAnimationFrame(animate);
    const delta = clock.getDelta();
    pbr.sharedUniforms.uTime.value += Math.min(delta, 0.05);

    const isPlaying = player.isLocked && !isPaused && !isGameOver;

    if (isPlaying) {
      player.update(delta);

      // 白天模式更新回忆打卡点
      const detectedMemory = memoryPoints.update(delta, player.position, currentMode);
      if (detectedMemory?.id !== activeMemory?.id) {
        activeMemory = detectedMemory;
        syncHud();
      }

      // 黑夜模式更新僵尸状态机、骨骼动画与波次
      const prevWave = zombieManager.currentWave;
      const prevRemaining = zombieManager.remainingInWave;
      const prevActive = zombieManager.activeCount;

      zombieManager.update(delta, player.position, true, (damage) => {
        sfx.playPlayerHurt();
        const died = player.takeDamage(damage);
        hud.flashDamage();
        if (died) {
          isGameOver = true;
          isPaused = true;
          player.unlock();
        }
        syncHud();
      });

      if (
        zombieManager.currentWave !== prevWave ||
        zombieManager.remainingInWave !== prevRemaining ||
        zombieManager.activeCount !== prevActive
      ) {
        syncHud();
      }
    } else {
      zombieManager.update(delta, player.position, false, () => {});
    }

    vegetation.update(delta);
    weaponSystem.update(delta);
    campusScene.update(delta, player.position);
    campusScene.render();
  }

  animate();
}

bootstrap().catch((err) => {
  console.error('CampusZ 初始化失败:', err);
});

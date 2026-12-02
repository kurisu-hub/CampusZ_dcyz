import './style.css';
import * as THREE from 'three';
import { MEMORY_POINTS } from './config';
import { CampusScene } from './scene/CampusScene';
import { CampusBuilder } from './scene/CampusBuilder';
import { MemoryPoints } from './scene/MemoryPoints';
import { PlayerController } from './player/PlayerController';
import { ZombieManager } from './zombie/ZombieManager';
import { WeaponSystem } from './zombie/WeaponSystem';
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

  // 1. 初始化场景、相机与灯光
  const campusScene = new CampusScene(canvasContainer);

  // 2. 构建校园地图（占位几何体 或 自定义 campus.glb）
  const campusBuilder = new CampusBuilder();
  const buildResult = await campusBuilder.buildCampus(campusScene.scene);

  // 3. 白天回忆打卡点
  const memoryPoints = new MemoryPoints(campusScene.scene, MEMORY_POINTS);

  // 4. 僵尸管理器
  const zombieManager = new ZombieManager(campusScene.scene);
  zombieManager.setColliders(buildResult.colliders);

  // 5. 第一人称玩家控制器 + 碰撞 + 手电筒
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

  // 6. 黑夜射击系统
  const weaponSystem = new WeaponSystem(campusScene.camera, zombieManager, {
    canFire: () => player.isLocked && !isPaused && !isGameOver,
    onShotResult: (result) => {
      if (result.hit) {
        hud.flashHitMarker(result.killed);
      }
      syncHud();
    },
  });
  weaponSystem.setEnvironmentMeshes(buildResult.environmentMeshes);

  // 7. HUD 界面
  const hud = new HudManager(hudRoot, {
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
        ? '🌙 已切换至【黑夜·校园打僵尸模式】—— 左键射击，F 键开关手电筒'
        : '☀️ 已切换至【白天·回忆母校模式】—— 靠近金色光柱查看回忆卡片'
    );
  }

  function restartGame(): void {
    isGameOver = false;
    player.reset();
    zombieManager.reset();
    applyMode(currentMode);
    player.lock();
    hud.showToast('已重置校园状态', 1600);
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
      flashlightOn: player.isFlashlightActive,
      activeMemory,
    });
  }

  // 初始模式应用与模型回退提示
  applyMode('day');
  if (buildResult.warning) {
    hud.showToast(buildResult.warning, 4200);
  } else if (buildResult.usedCustomModel) {
    hud.showToast('已成功加载自定义校园模型 campus.glb', 2800);
  }

  // 主渲染循环
  const clock = new THREE.Clock();

  function animate(): void {
    requestAnimationFrame(animate);
    const delta = clock.getDelta();

    const isPlaying = player.isLocked && !isPaused && !isGameOver;

    if (isPlaying) {
      player.update(delta);

      // 白天模式更新回忆打卡点
      const detectedMemory = memoryPoints.update(delta, player.position, currentMode);
      if (detectedMemory?.id !== activeMemory?.id) {
        activeMemory = detectedMemory;
        syncHud();
      }

      // 黑夜模式更新僵尸与射击反馈
      const prevZombieCount = zombieManager.activeCount;
      zombieManager.update(delta, player.position, true, (damage) => {
        const died = player.takeDamage(damage);
        hud.flashDamage();
        if (died) {
          isGameOver = true;
          isPaused = true;
          player.unlock();
        }
        syncHud();
      });

      if (zombieManager.activeCount !== prevZombieCount) {
        syncHud();
      }
    }

    weaponSystem.update(delta);
    campusScene.render();
  }

  animate();
}

bootstrap().catch((err) => {
  console.error('CampusZ 初始化失败:', err);
});

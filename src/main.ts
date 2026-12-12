import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { CAMPUS_CONFIG, MEMORY_POINTS, PLAYER_CONFIG } from './config';
import { CampusScene } from './scene/CampusScene';
import { loadSurface, ProceduralPBR } from './scene/ProceduralPBR';
import { GpuPBRGenerator } from './scene/GpuPBRGenerator';
import { CampusBuilder } from './scene/CampusBuilder';
import { MainGateBuilder } from './scene/MainGateBuilder';
import { VegetationSystem } from './scene/VegetationSystem';
import { MemoryPoints } from './scene/MemoryPoints';
import { PlayerController } from './player/PlayerController';
import { ZombieManager } from './zombie/ZombieManager';
import { WeaponSystem } from './zombie/WeaponSystem';
import { SoundEffects } from './zombie/SoundEffects';
import { HudManager } from './ui/HudManager';
import { FrameDiagnostics } from './FrameDiagnostics';
import type { GameMode, MemoryPointData } from './types';

const startupOverlay = document.getElementById('startup-overlay');
const startupStatus = document.getElementById('startup-status');
const startupRetry = document.getElementById('startup-retry');

/** 在初始化纹理或首次渲染前留出一帧，让浏览器先显示当前阶段。 */
async function reportStartup(message: string): Promise<void> {
  if (startupStatus) startupStatus.textContent = message;
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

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

  await reportStartup('正在准备 3D 渲染和校园材质…');
  // 1. 初始化场景、相机、AgX 渲染管线与大气天空
  const [sky, asphalt, pavers, bark] = await Promise.all([
    new RGBELoader().loadAsync('/materials/outdoor/day.hdr').catch((err) => {
      console.warn('[Campus] 天空全景不可用，改用程序天空。', err);
      return undefined;
    }),
    loadSurface('asphalt_02'),
    loadSurface('square_concrete_pavers'),
    loadSurface('japanese_camphor_bark'),
  ]);
  const campusScene = new CampusScene(canvasContainer, sky);

  // 2. 道路和树皮优先用扫描材质，缺失的表面再由原生成器补齐。
  const pbr = new ProceduralPBR(campusScene.renderer, bark);
  const gpuPbr = new GpuPBRGenerator(campusScene.renderer, { asphalt, pavers });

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

  await reportStartup('正在加载校园建筑和角色…');
  // 5. 并行加载校园建筑模型（自动注入 GPU 1024px PBR 贴图与世界 UV）与骨骼动画僵尸模型
  const campusBuilder = new CampusBuilder(pbr, gpuPbr);
  const gateDecoder = new DRACOLoader().setDecoderPath(CAMPUS_CONFIG.DRACO_DECODER_PATH);
  const gateLoader = new GLTFLoader().setDRACOLoader(gateDecoder);
  const [buildResult, zombieModelResult, gateModel] = await Promise.all([
    campusBuilder.buildCampus(campusScene.scene),
    zombieManager.preloadModel(),
    gateLoader.loadAsync('/models/south-gate.glb')
      .then((gltf) => gltf.scene)
      .catch((err) => {
        console.warn('[MainGate] 独立门体加载失败，使用原有程序化校门。', err);
        return undefined;
      })
      .finally(() => gateDecoder.dispose()),
  ]);
  if (buildResult.streetLampEmitters) campusScene.atmosphere.setStreetLampEmitters(buildResult.streetLampEmitters);

  // 5B. 构建 Saltline 级高精度微缩拼装常德市鼎城区第一中学南正大门标杆区域
  const mainGate = new MainGateBuilder(campusScene.scene, pbr, gpuPbr, gateModel);
  const allColliders = [...buildResult.colliders, ...mainGate.colliders];
  const allEnvironmentMeshes = [...buildResult.environmentMeshes, ...mainGate.meshes];

  zombieManager.setColliders(allColliders);

  // 6. 构建高精分枝树林、摇曳草丛与随风飘扬的布料校旗
  const vegetation = new VegetationSystem(campusScene.scene, pbr, allEnvironmentMeshes);

  // 7. 白天回忆打卡点
  const memoryPoints = new MemoryPoints(campusScene.scene, MEMORY_POINTS);

  // 8. 第一人称玩家控制器 + 碰撞 + 手电筒
  const player = new PlayerController(
    campusScene.camera,
    campusScene.renderer.domElement,
    {
      onLock: (usesDragLook) => {
        if (!isGameOver) {
          isPaused = false;
          syncHud();
          if (usesDragLook) {
            hud.showToast('按住鼠标左键拖动视角，WASD 移动，ESC 打开菜单。', 4200);
          }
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
  player.setColliders(allColliders);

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
  weaponSystem.setEnvironmentMeshes(allEnvironmentMeshes);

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
    mainGate.applyMode(mode);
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

  // 第一帧至少成功提交后才显示「开始探索」，避免用户在渲染阻塞时点到按钮。
  applyMode('day');
  // 对比页可直接从科技楼庭院开始漫游，默认校园入口仍按配置出生。
  if (new URLSearchParams(location.search).get('view') === 'observatory'
    && buildResult.campusGroup.getObjectByName('ScienceObservatory')) {
    campusScene.camera.position.set(-72, PLAYER_CONFIG.EYE_HEIGHT + .12, -32.4);
    campusScene.camera.lookAt(-89, 10.8, -64);
  }
  await reportStartup('正在预热昼夜画面和角色，首次打开可能较慢…');
  sfx.prepare();
  const warmupPosition = campusScene.camera.getWorldDirection(new THREE.Vector3())
    .multiplyScalar(5).add(player.position);
  const removeZombieWarmup = zombieManager.addRenderWarmup(warmupPosition);
  try {
    await campusScene.prewarmShaders();
    if (removeZombieWarmup) {
      campusScene.renderWarmup(player.position);
    }
  } finally {
    removeZombieWarmup?.();
  }
  if (buildResult.warning) {
    hud.showToast(buildResult.warning, 4200);
  } else if (zombieModelResult.loaded) {
    hud.showToast('已就绪：高精校园 PBR 场景与骨骼僵尸已加载', 2600);
  } else if (zombieModelResult.warning) {
    hud.showToast(zombieModelResult.warning, 3600);
  }

  // 主渲染循环
  const clock = new THREE.Clock();
  const diagnostics = new URLSearchParams(location.search).get('perf') === '1'
    ? new FrameDiagnostics(campusScene.renderer, () => campusScene.getRenderResolution())
    : undefined;

  function animate(): void {
    const delta = clock.getDelta();
    const frameStart = diagnostics?.beginFrame() ?? 0;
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

    const grassStart = diagnostics ? performance.now() : 0;
    const grassTilePrepared = vegetation.update(delta, player.position);
    const sceneStart = diagnostics ? performance.now() : 0;
    weaponSystem.update(delta);
    campusBuilder.updateHallLighting(player.position, currentMode);
    const hasMovingCasters = isPlaying && currentMode === 'night' && zombieManager.activeCount > 0;
    const flashlightShadowDirty = player.scheduleFlashlightShadow(delta, hasMovingCasters);
    campusScene.update(delta, player.position, flashlightShadowDirty, hasMovingCasters);
    const renderStart = diagnostics ? performance.now() : 0;
    const shadowRefresh = campusScene.renderer.shadowMap.needsUpdate;
    campusBuilder.updateHallReflections(campusScene.renderer, campusScene.scene, campusScene.camera);
    campusScene.render();
    diagnostics?.record({
      frameMs: delta * 1000,
      gameplayMs: grassStart - frameStart,
      grassMs: sceneStart - grassStart,
      sceneMs: renderStart - sceneStart,
      renderSubmitMs: performance.now() - renderStart,
      grassTilePrepared,
      shadowRefresh,
    }, currentMode);
    requestAnimationFrame(animate);
  }

  animate();
  // 首帧准备发生在启动提示期间，后续游戏帧从启动完成时开始计时。
  clock.start();
  if (startupOverlay) startupOverlay.hidden = true;
}

bootstrap().catch((err) => {
  console.error('CampusZ 初始化失败:', err);
  if (startupStatus) {
    startupStatus.textContent = err instanceof Error && /WebGL context/i.test(err.message)
      ? '浏览器无法启动 WebGL 2。请启用图形加速，或在独立的 Chrome / Edge 窗口中打开。'
      : '校园场景启动失败，请重新加载页面。';
  }
  if (startupRetry) startupRetry.hidden = false;
});

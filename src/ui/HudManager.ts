import type { HudSnapshot } from '../types';

export interface HudCallbacks {
  onResume: () => void;
  onToggleMode: () => void;
  onRestart: () => void;
}

/**
 * 管理全部 HTML/CSS HUD 界面：
 * - 模式指示器与一键切换按钮
 * - 白天模式回忆卡片弹窗
 * - 黑夜模式准星、命中反馈、血条、击杀数、受伤红屏
 * - ESC 暂停菜单与死亡重新开始界面
 */
export class HudManager {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private modeBadge!: HTMLElement;
  private modeSwitchBtn!: HTMLButtonElement;
  private flashlightBadge!: HTMLElement;

  private nightStatsPanel!: HTMLElement;
  private waveNumberEl!: HTMLElement;
  private remainingZombiesEl!: HTMLElement;
  private killCountEl!: HTMLElement;
  private waveBannerEl!: HTMLElement;
  private waveBannerTitleEl!: HTMLElement;
  private waveBannerSubEl!: HTMLElement;

  private healthPanel!: HTMLElement;
  private healthFillEl!: HTMLElement;
  private healthTextEl!: HTMLElement;

  private crosshairEl!: HTMLElement;
  private damageOverlayEl!: HTMLElement;

  private memoryCardEl!: HTMLElement;
  private memorySubtitleEl!: HTMLElement;
  private memoryTitleEl!: HTMLElement;
  private memoryDescEl!: HTMLElement;

  private pauseOverlayEl!: HTMLElement;
  private pauseResumeBtn!: HTMLButtonElement;
  private pauseToggleModeBtn!: HTMLButtonElement;
  private pauseRestartBtn!: HTMLButtonElement;
  private pauseModeHintEl!: HTMLElement;

  private gameOverOverlayEl!: HTMLElement;
  private finalWaveEl!: HTMLElement;
  private finalKillsEl!: HTMLElement;
  private gameOverRestartBtn!: HTMLButtonElement;
  private gameOverDayBtn!: HTMLButtonElement;

  private toastEl!: HTMLElement;

  private toastTimer: number | null = null;
  private waveBannerTimer: number | null = null;
  private hitMarkerTimer: number | null = null;
  private damageFlashTimer: number | null = null;
  private hasStartedOnce = false;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.buildDom();
    this.bindEvents();
  }

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="hud-damage-vignette" id="hud-damage-vignette"></div>
      <div class="hud-toast" id="hud-toast"></div>

      <!-- 顶部栏 -->
      <div class="hud-top-bar">
        <div class="hud-top-left">
          <div class="hud-badge" id="hud-mode-badge">☀️ 白天 · 回忆母校模式</div>
          <button class="hud-btn-small" id="hud-mode-switch-btn" type="button">切换模式 [M]</button>
          <div class="hud-badge hud-badge-subtle hidden" id="hud-flashlight-badge">🔦 手电筒：开 [F]</div>
        </div>

        <div class="hud-top-right hidden" id="hud-night-stats">
          <div class="hud-stat-pill wave-pill">🌊 第 <strong id="hud-wave-number">1</strong> 波</div>
          <div class="hud-stat-pill">🧟 剩余僵尸：<strong id="hud-wave-remaining">0</strong></div>
          <div class="hud-stat-pill">💀 击杀：<strong id="hud-kill-count">0</strong></div>
        </div>
      </div>

      <!-- 波次提示大横幅 -->
      <div class="hud-wave-banner" id="hud-wave-banner">
        <div class="wave-banner-title" id="hud-wave-banner-title"></div>
        <div class="wave-banner-sub" id="hud-wave-banner-sub"></div>
      </div>

      <!-- 屏幕中心准星（仅黑夜模式显示） -->
      <div class="hud-crosshair hidden" id="hud-crosshair">
        <span class="ch-line ch-top"></span>
        <span class="ch-line ch-bottom"></span>
        <span class="ch-line ch-left"></span>
        <span class="ch-line ch-right"></span>
        <span class="ch-dot"></span>
      </div>

      <!-- 白天模式回忆打卡卡片 -->
      <div class="hud-memory-card" id="hud-memory-card">
        <div class="memory-subtitle" id="hud-memory-subtitle"></div>
        <h3 class="memory-title" id="hud-memory-title"></h3>
        <p class="memory-desc" id="hud-memory-desc"></p>
      </div>

      <!-- 黑夜模式左下角玩家生命值 -->
      <div class="hud-health-panel hidden" id="hud-health-panel">
        <div class="health-header">
          <span>❤️ 生命值</span>
          <span id="hud-health-text">100 / 100</span>
        </div>
        <div class="health-track">
          <div class="health-fill" id="hud-health-fill" style="width: 100%"></div>
        </div>
      </div>

      <!-- ESC 暂停 / 启动菜单 -->
      <div class="hud-modal-overlay" id="hud-pause-overlay">
        <div class="hud-modal-card">
          <div class="modal-eyebrow">CAMPUSZ 3D</div>
          <h1 class="modal-title">3D 校园互动漫游</h1>
          <p class="modal-subtitle" id="hud-pause-mode-hint">当前模式：白天 · 回忆母校</p>

          <div class="modal-actions">
            <button class="btn-primary" id="btn-pause-resume" type="button">开始探索</button>
            <button class="btn-secondary" id="btn-pause-toggle-mode" type="button">切换至黑夜打僵尸模式</button>
            <button class="btn-ghost" id="btn-pause-restart" type="button">重置位置 / 重新开始</button>
          </div>

          <div class="controls-grid">
            <div><kbd>W A S D</kbd> 移动</div>
            <div><kbd>Shift</kbd> 奔跑</div>
            <div><kbd>Space</kbd> 跳跃</div>
            <div><kbd>鼠标</kbd> 旋转视角</div>
            <div><kbd>左键</kbd> 黑夜射击</div>
            <div><kbd>M</kbd> 切换昼夜模式</div>
            <div><kbd>F</kbd> 开关手电筒</div>
            <div><kbd>ESC</kbd> 暂停 / 菜单</div>
          </div>
        </div>
      </div>

      <!-- 黑夜模式死亡结算弹窗 -->
      <div class="hud-modal-overlay hidden" id="hud-gameover-overlay">
        <div class="hud-modal-card gameover-card">
          <div class="modal-eyebrow danger">GAME OVER</div>
          <h1 class="modal-title">校园失守</h1>
          <p class="modal-subtitle">
            坚守至 <strong>第 <span id="hud-final-wave">1</span> 波</strong>，共击杀僵尸：<strong id="hud-final-kills">0</strong> 只
          </p>

          <div class="modal-actions">
            <button class="btn-primary danger-btn" id="btn-gameover-restart" type="button">重新开始</button>
            <button class="btn-secondary" id="btn-gameover-day" type="button">切回白天漫游</button>
          </div>
        </div>
      </div>
    `;

    this.modeBadge = this.query('#hud-mode-badge');
    this.modeSwitchBtn = this.query('#hud-mode-switch-btn');
    this.flashlightBadge = this.query('#hud-flashlight-badge');

    this.nightStatsPanel = this.query('#hud-night-stats');
    this.waveNumberEl = this.query('#hud-wave-number');
    this.remainingZombiesEl = this.query('#hud-wave-remaining');
    this.killCountEl = this.query('#hud-kill-count');
    this.waveBannerEl = this.query('#hud-wave-banner');
    this.waveBannerTitleEl = this.query('#hud-wave-banner-title');
    this.waveBannerSubEl = this.query('#hud-wave-banner-sub');

    this.healthPanel = this.query('#hud-health-panel');
    this.healthFillEl = this.query('#hud-health-fill');
    this.healthTextEl = this.query('#hud-health-text');

    this.crosshairEl = this.query('#hud-crosshair');
    this.damageOverlayEl = this.query('#hud-damage-vignette');

    this.memoryCardEl = this.query('#hud-memory-card');
    this.memorySubtitleEl = this.query('#hud-memory-subtitle');
    this.memoryTitleEl = this.query('#hud-memory-title');
    this.memoryDescEl = this.query('#hud-memory-desc');

    this.pauseOverlayEl = this.query('#hud-pause-overlay');
    this.pauseResumeBtn = this.query('#btn-pause-resume');
    this.pauseToggleModeBtn = this.query('#btn-pause-toggle-mode');
    this.pauseRestartBtn = this.query('#btn-pause-restart');
    this.pauseModeHintEl = this.query('#hud-pause-mode-hint');

    this.gameOverOverlayEl = this.query('#hud-gameover-overlay');
    this.finalWaveEl = this.query('#hud-final-wave');
    this.finalKillsEl = this.query('#hud-final-kills');
    this.gameOverRestartBtn = this.query('#btn-gameover-restart');
    this.gameOverDayBtn = this.query('#btn-gameover-day');

    this.toastEl = this.query('#hud-toast');
  }

  private bindEvents(): void {
    this.modeSwitchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleMode();
    });

    this.pauseResumeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hasStartedOnce = true;
      this.callbacks.onResume();
    });

    this.pauseToggleModeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleMode();
    });

    this.pauseRestartBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hasStartedOnce = true;
      this.callbacks.onRestart();
    });

    this.gameOverRestartBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hasStartedOnce = true;
      this.callbacks.onRestart();
    });

    this.gameOverDayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleMode();
      this.callbacks.onRestart();
    });
  }

  public update(state: HudSnapshot): void {
    const isNight = state.mode === 'night';

    // 模式标签
    this.modeBadge.textContent = isNight
      ? '🌙 黑夜 · 校园打僵尸模式'
      : '☀️ 白天 · 回忆母校模式';
    this.modeBadge.classList.toggle('night', isNight);

    // 手电筒状态
    this.flashlightBadge.classList.toggle('hidden', !isNight);
    this.flashlightBadge.textContent = state.flashlightOn
      ? '🔦 手电筒：开 [F]'
      : '🔦 手电筒：关 [F]';

    // 夜晚波次、剩余僵尸与生命值面板
    this.nightStatsPanel.classList.toggle('hidden', !isNight);
    this.healthPanel.classList.toggle('hidden', !isNight);
    // 快速切回白天时，立即撤下还在计时的夜间提示。
    if (!isNight && this.waveBannerTimer !== null) {
      window.clearTimeout(this.waveBannerTimer);
      this.waveBannerTimer = null;
      this.waveBannerEl.classList.remove('visible');
    }
    this.waveNumberEl.textContent = String(state.wave);
    this.remainingZombiesEl.textContent = `${state.remainingInWave} / ${state.waveTotal}`;
    this.killCountEl.textContent = String(state.kills);

    const hpPercent = Math.max(0, Math.min(100, (state.health / state.maxHealth) * 100));
    this.healthFillEl.style.width = `${hpPercent}%`;
    this.healthFillEl.classList.toggle('low', hpPercent <= 35);
    this.healthTextEl.textContent = `${Math.ceil(state.health)} / ${state.maxHealth}`;

    // 准星仅在黑夜且未暂停/未结束时显示
    const showCrosshair = isNight && !state.isPaused && !state.isGameOver;
    this.crosshairEl.classList.toggle('hidden', !showCrosshair);

    // 白天回忆打卡卡片
    if (!isNight && state.activeMemory && !state.isGameOver) {
      this.memorySubtitleEl.textContent = state.activeMemory.subtitle;
      this.memoryTitleEl.textContent = state.activeMemory.title;
      this.memoryDescEl.textContent = state.activeMemory.description;
      this.memoryCardEl.classList.add('visible');
    } else {
      this.memoryCardEl.classList.remove('visible');
    }

    // 暂停菜单
    this.pauseOverlayEl.classList.toggle('hidden', !state.isPaused || state.isGameOver);
    this.pauseResumeBtn.textContent = this.hasStartedOnce ? '继续游戏' : '开始探索';
    this.pauseModeHintEl.textContent = isNight
      ? '当前模式：黑夜 · 校园打僵尸（手电筒 + 左键射击）'
      : '当前模式：白天 · 回忆母校（靠近地面光环触发回忆卡片）';
    this.pauseToggleModeBtn.textContent = isNight
      ? '切换至白天 · 回忆母校模式'
      : '切换至黑夜 · 校园打僵尸模式';

    // 死亡结算弹窗
    this.gameOverOverlayEl.classList.toggle('hidden', !state.isGameOver);
    this.finalWaveEl.textContent = String(state.wave);
    this.finalKillsEl.textContent = String(state.kills);
  }

  public showWaveBanner(title: string, subtitle: string, durationMs = 2600): void {
    this.waveBannerTitleEl.textContent = title;
    this.waveBannerSubEl.textContent = subtitle;
    this.waveBannerEl.classList.add('visible');

    if (this.waveBannerTimer !== null) {
      window.clearTimeout(this.waveBannerTimer);
    }
    this.waveBannerTimer = window.setTimeout(() => {
      this.waveBannerEl.classList.remove('visible');
      this.waveBannerTimer = null;
    }, durationMs);
  }

  public flashHitMarker(killed: boolean): void {
    this.crosshairEl.classList.remove('hit', 'kill');
    // 强制重排以重启动画
    void this.crosshairEl.offsetWidth;
    this.crosshairEl.classList.add(killed ? 'kill' : 'hit');

    if (this.hitMarkerTimer !== null) {
      window.clearTimeout(this.hitMarkerTimer);
    }
    this.hitMarkerTimer = window.setTimeout(() => {
      this.crosshairEl.classList.remove('hit', 'kill');
    }, 150);
  }

  public flashDamage(): void {
    this.damageOverlayEl.classList.add('active');
    if (this.damageFlashTimer !== null) {
      window.clearTimeout(this.damageFlashTimer);
    }
    this.damageFlashTimer = window.setTimeout(() => {
      this.damageOverlayEl.classList.remove('active');
    }, 240);
  }

  public showToast(message: string, durationMs = 2600): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
    }, durationMs);
  }

  private query<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`HUD element not found: ${selector}`);
    }
    return el;
  }
}

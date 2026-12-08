/**
 * 基于 Web Audio API 合成的轻量级战斗音效模块（无需外部音频文件）：
 * - 枪声（高频脆响 + 低频膛压冲击）
 * - 命中音效（普通命中清脆反馈 / 爆头高音双响）
 * - 击杀确认音效
 * - 玩家受击低沉闷响
 * - 新波次号角提示音
 */
export class SoundEffects {
  private audioCtx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  /** 在启动遮罩期间分配音频上下文和枪声缓冲，实际播放时再恢复音频设备。 */
  public prepare(): void {
    this.getAudioResources();
  }

  private getAudioResources(): AudioContext | null {
    try {
      if (!this.audioCtx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        this.audioCtx = new AudioCtx();
      }
      if (!this.noiseBuffer) {
        const len = Math.floor(this.audioCtx.sampleRate * 0.25);
        this.noiseBuffer = this.audioCtx.createBuffer(1, len, this.audioCtx.sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  private ensureContext(): AudioContext | null {
    const ctx = this.getAudioResources();
    if (ctx?.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  /** 合成干脆有力的枪声 */
  public playGunshot(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;

    // 1. 枪口爆裂噪声层
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.12);
    filter.Q.value = 0.85;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.32, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

    noise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.14);

    // 2. 低频膛压冲击层
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(175, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.085);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.28, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  /** 合成命中反馈音（爆头更高亢清脆） */
  public playHit(isHeadshot = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    // 短促清晰的命中确认 "tick"
    const osc = ctx.createOscillator();
    osc.type = isHeadshot ? 'sine' : 'triangle';
    const baseFreq = isHeadshot ? 1480 : 920;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.55, now + 0.055);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(isHeadshot ? 0.22 : 0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.065);

    // 爆头追加第二声脆响
    if (isHeadshot) {
      const ping = ctx.createOscillator();
      ping.type = 'sine';
      ping.frequency.setValueAtTime(2100, now + 0.035);
      ping.frequency.exponentialRampToValueAtTime(1650, now + 0.11);

      const pingGain = ctx.createGain();
      pingGain.gain.setValueAtTime(0.16, now + 0.035);
      pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

      ping.connect(pingGain);
      pingGain.connect(ctx.destination);
      ping.start(now + 0.035);
      ping.stop(now + 0.125);
    }
  }

  /** 击杀僵尸确认音效 */
  public playKill(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  /** 玩家被僵尸抓伤音效 */
  public playPlayerHurt(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.18);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  /** 新波次来袭低沉号角提示 */
  public playWaveStart(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const notes = [196, 246.94]; // G3 -> B3
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.14;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, start);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 680;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.44);
    });
  }

  public dispose(): void {
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.noiseBuffer = null;
  }
}

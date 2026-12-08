import type { WebGLRenderer } from 'three';
import type { GameMode } from './types';

interface FrameSample {
  frameMs: number;
  gameplayMs: number;
  grassMs: number;
  sceneMs: number;
  renderSubmitMs: number;
  grassTilePrepared: boolean;
  shadowRefresh: boolean;
}

function summarize(samples: number[]): { p50: number; p95: number; max: number } {
  samples.sort((a, b) => a - b);
  const rounded = (i: number) => Math.round(samples[i] * 10) / 10;
  return {
    p50: rounded(Math.floor((samples.length - 1) * 0.5)),
    p95: rounded(Math.floor((samples.length - 1) * 0.95)),
    max: rounded(samples.length - 1),
  };
}

/** 通过 ?perf=1 开启。每两秒汇总帧间隔、CPU 分段及 GPU 绘制规模。 */
export class FrameDiagnostics {
  private readonly samples: FrameSample[] = [];
  private windowStarted = performance.now();
  private drawCalls = 0;
  private triangles = 0;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly getRenderResolution: () => [number, number]
  ) {
    // 合并阴影和各后处理 pass 的绘制统计，避免只读到最后一个全屏四边形。
    this.renderer.info.autoReset = false;
  }

  public beginFrame(): number {
    this.renderer.info.reset();
    return performance.now();
  }

  public record(sample: FrameSample, mode: GameMode): void {
    const now = performance.now();
    if (document.hidden || sample.frameMs <= 0) {
      this.reset(now);
      return;
    }

    this.samples.push(sample);
    this.drawCalls += this.renderer.info.render.calls;
    this.triangles += this.renderer.info.render.triangles;
    if (now - this.windowStarted < 2000) return;

    const count = this.samples.length;
    const elapsed = this.samples.reduce((total, frame) => total + frame.frameMs, 0);
    const duration = (key: 'frameMs' | 'gameplayMs' | 'grassMs' | 'sceneMs' | 'renderSubmitMs') =>
      summarize(this.samples.map((frame) => frame[key]));
    console.info('[CampusZ perf]', {
      mode,
      fps: Math.round(1000 * count / elapsed),
      frameMs: duration('frameMs'),
      cpuMs: {
        gameplay: duration('gameplayMs'),
        grass: duration('grassMs'),
        scene: duration('sceneMs'),
        renderSubmit: duration('renderSubmitMs'),
      },
      grassTilesPrepared: this.samples.filter((frame) => frame.grassTilePrepared).length,
      shadowRefreshes: this.samples.filter((frame) => frame.shadowRefresh).length,
      avgDrawCalls: Math.round(this.drawCalls / count),
      avgTriangles: Math.round(this.triangles / count),
      canvas: [this.renderer.domElement.width, this.renderer.domElement.height],
      renderResolution: this.getRenderResolution(),
    });
    this.reset(now);
  }

  private reset(now: number): void {
    this.samples.length = 0;
    this.windowStarted = now;
    this.drawCalls = 0;
    this.triangles = 0;
  }
}

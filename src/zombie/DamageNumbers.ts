import * as THREE from 'three';

interface FloatingNumber {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  velocity: THREE.Vector3;
  age: number;
  lifetime: number;
  baseScaleX: number;
  baseScaleY: number;
}

/**
 * 3D 世界空间伤害飘字系统：
 * - 命中僵尸时在子弹击中点弹出飘字（支持普通伤害与爆头暴击配色）
 * - 向上缓动漂移并在生命周期末尾平滑淡出
 */
export class DamageNumbers {
  private readonly root = new THREE.Group();
  private readonly active: FloatingNumber[] = [];
  private readonly textureCache = new Map<string, THREE.CanvasTexture>();

  constructor(scene: THREE.Scene) {
    this.root.name = 'DamageNumbersRoot';
    scene.add(this.root);
  }

  public spawn(worldPos: THREE.Vector3, damage: number, isHeadshot = false): void {
    const label = isHeadshot ? `-${damage} 暴击!` : `-${damage}`;
    const cacheKey = `${label}|${isHeadshot ? 'crit' : 'norm'}`;

    let texture = this.textureCache.get(cacheKey);
    if (!texture) {
      texture = this.createTextTexture(label, isHeadshot);
      this.textureCache.set(cacheKey, texture);
    }

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
    });

    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 999;

    // 在命中点附近加入极轻微水平随机偏移，连射时文字不完全重叠
    const jitterX = (Math.random() - 0.5) * 0.28;
    const jitterZ = (Math.random() - 0.5) * 0.28;
    sprite.position.set(worldPos.x + jitterX, worldPos.y + 0.18, worldPos.z + jitterZ);

    const baseScaleX = isHeadshot ? 1.55 : 0.95;
    const baseScaleY = isHeadshot ? 0.52 : 0.42;
    sprite.scale.set(baseScaleX, baseScaleY, 1);

    this.root.add(sprite);

    this.active.push({
      sprite,
      material,
      velocity: new THREE.Vector3(
        (Math.random() - 0.5) * 0.55,
        isHeadshot ? 2.1 : 1.65,
        (Math.random() - 0.5) * 0.55
      ),
      age: 0,
      lifetime: isHeadshot ? 0.85 : 0.7,
      baseScaleX,
      baseScaleY,
    });
  }

  public update(delta: number): void {
    const dt = Math.min(delta, 0.05);

    for (let i = this.active.length - 1; i >= 0; i--) {
      const item = this.active[i];
      item.age += dt;
      const t = item.age / item.lifetime;

      if (t >= 1) {
        this.root.remove(item.sprite);
        item.material.dispose();
        this.active.splice(i, 1);
        continue;
      }

      // 向上减速漂移
      item.sprite.position.addScaledVector(item.velocity, dt);
      item.velocity.y *= Math.max(0, 1 - dt * 2.4);

      // 弹出瞬间略微放大，随后平滑回归并淡出
      const popScale = t < 0.15 ? 0.8 + (t / 0.15) * 0.35 : 1.15 - (t - 0.15) * 0.2;
      item.sprite.scale.set(item.baseScaleX * popScale, item.baseScaleY * popScale, 1);

      item.material.opacity = t < 0.55 ? 1 : Math.max(0, 1 - (t - 0.55) / 0.45);
    }
  }

  public clear(): void {
    for (const item of this.active) {
      this.root.remove(item.sprite);
      item.material.dispose();
    }
    this.active.length = 0;
  }

  private createTextTexture(text: string, isHeadshot: boolean): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = isHeadshot ? 320 : 192;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');

    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.font = isHeadshot
        ? '900 44px "Segoe UI", "PingFang SC", sans-serif'
        : '800 42px "Segoe UI", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const cx = canvas.width / 2;
      const cy = canvas.height / 2;

      // 黑色粗描边保证在手电筒亮区与暗区都清晰可读
      ctx.lineWidth = 8;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
      ctx.strokeText(text, cx, cy);

      ctx.fillStyle = isHeadshot ? '#ff4d4f' : '#ffd166';
      ctx.fillText(text, cx, cy);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  public dispose(): void {
    this.clear();
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
  }
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ColliderBox, GameMode } from '../types';
import { injectWorldDetailShader, type ProceduralPBR } from './ProceduralPBR';
import type { GpuPBRGenerator } from './GpuPBRGenerator';

/**
 * Saltline 同款倒角立方体生成器 (Ge)：
 * 为每个构件生成真实 45° 倒角棱边与 1:1 世界米制 UV，
 * 让所有石材拼缝、金属框、设备机箱边缘在日照/夜景下产生真实高光切线，告别生硬 90° 直角积木感
 */
function createChamferBox(
  w: number,
  h: number,
  d: number,
  bevel = 0.018,
  tileMeters = 2.4
): THREE.BufferGeometry {
  const half = [w * 0.5, h * 0.5, d * 0.5];
  const b = Math.max(0.001, Math.min(bevel, half[0] * 0.85, half[1] * 0.85, half[2] * 0.85));

  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];

  for (let p = 0; p < 8; p++) {
    for (let axis = 0; axis < 3; axis++) {
      const s = [p & 1 ? 1 : -1, p & 2 ? 1 : -1, p & 4 ? 1 : -1];
      const vx = s[0] * (half[0] - (axis !== 0 ? b : 0));
      const vy = s[1] * (half[1] - (axis !== 1 ? b : 0));
      const vz = s[2] * (half[2] - (axis !== 2 ? b : 0));
      pos.push(vx, vy, vz);
      norm.push(axis === 0 ? s[0] : 0, axis === 1 ? s[1] : 0, axis === 2 ? s[2] : 0);

      const inv = 1 / tileMeters;
      if (axis === 0) uv.push(vz * inv, vy * inv);
      else if (axis === 1) uv.push(vx * inv, vz * inv);
      else uv.push(vx * inv, vy * inv);
    }
  }

  const idxOf = (corner: number, axis: number): number => corner * 3 + axis;
  const pushTri = (i0: number, i1: number, i2: number, nx: number, ny: number, nz: number): void => {
    const ax = pos[i1 * 3] - pos[i0 * 3];
    const ay = pos[i1 * 3 + 1] - pos[i0 * 3 + 1];
    const az = pos[i1 * 3 + 2] - pos[i0 * 3 + 2];
    const bx = pos[i2 * 3] - pos[i0 * 3];
    const by = pos[i2 * 3 + 1] - pos[i0 * 3 + 1];
    const bz = pos[i2 * 3 + 2] - pos[i0 * 3 + 2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    if (cx * nx + cy * ny + cz * nz >= 0) {
      indices.push(i0, i1, i2);
    } else {
      indices.push(i0, i2, i1);
    }
  };

  for (let axis = 0; axis < 3; axis++) {
    const d1 = (axis + 1) % 3;
    const d2 = (axis + 2) % 3;
    for (const side of [0, 1]) {
      const c = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ].map(([u, v]) => (side << axis) | (u << d1) | (v << d2));
      const n = [0, 0, 0];
      n[axis] = side ? 1 : -1;
      pushTri(idxOf(c[0], axis), idxOf(c[1], axis), idxOf(c[2], axis), n[0], n[1], n[2]);
      pushTri(idxOf(c[0], axis), idxOf(c[2], axis), idxOf(c[3], axis), n[0], n[1], n[2]);
    }
    for (const s1 of [0, 1]) {
      for (const s2 of [0, 1]) {
        const c0 = (s1 << d1) | (s2 << d2);
        const c1 = c0 | (1 << axis);
        const n = [0, 0, 0];
        n[d1] = s1 ? 1 : -1;
        n[d2] = s2 ? 1 : -1;
        pushTri(idxOf(c0, d1), idxOf(c1, d1), idxOf(c1, d2), n[0], n[1], n[2]);
        pushTri(idxOf(c0, d1), idxOf(c1, d2), idxOf(c0, d2), n[0], n[1], n[2]);
      }
    }
  }
  for (let p = 0; p < 8; p++) {
    pushTri(
      idxOf(p, 0),
      idxOf(p, 1),
      idxOf(p, 2),
      p & 1 ? 1 : -1,
      p & 2 ? 1 : -1,
      p & 4 ? 1 : -1
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  return geo.toNonIndexed();
}

function bakeVertexColor(
  geo: THREE.BufferGeometry,
  colorOrFn: THREE.Color | ((x: number, y: number, z: number) => number),
  tint?: THREE.Color
): void {
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const tr = tint ? tint.r : 1.0;
  const tg = tint ? tint.g : 1.0;
  const tb = tint ? tint.b : 1.0;

  if (colorOrFn instanceof THREE.Color) {
    for (let i = 0; i < pos.count; i++) {
      colors[i * 3] = colorOrFn.r;
      colors[i * 3 + 1] = colorOrFn.g;
      colors[i * 3 + 2] = colorOrFn.b;
    }
  } else {
    for (let i = 0; i < pos.count; i++) {
      const k = colorOrFn(pos.getX(i), pos.getY(i), pos.getZ(i));
      colors[i * 3] = k * tr;
      colors[i * 3 + 1] = k * tg;
      colors[i * 3 + 2] = k * tb;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function normalizedNonIndexed(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (!g.getAttribute('uv')) {
    const count = g.getAttribute('position').count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (!g.getAttribute('color')) {
    const count = g.getAttribute('position').count;
    const cols = new Float32Array(count * 3).fill(1.0);
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv' && key !== 'color') {
      g.deleteAttribute(key);
    }
  }
  return g;
}

function buildVerticalCoupletTexture(text: string, anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  grad.addColorStop(0, '#b51b1a');
  grad.addColorStop(0.5, '#991313');
  grad.addColorStop(1, '#7d0d0e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 暗纹宣纸金丝底理
  ctx.fillStyle = 'rgba(255, 215, 110, 0.06)';
  for (let i = 0; i < 900; i++) {
    const x = ((Math.sin(i * 91.7) * 0.5 + 0.5) * canvas.width) | 0;
    const y = ((Math.sin(i * 213.3) * 0.5 + 0.5) * canvas.height) | 0;
    ctx.fillRect(x, y, 3, 3);
  }

  // 双层描金边框
  ctx.strokeStyle = '#ebc365';
  ctx.lineWidth = 6;
  ctx.strokeRect(12, 14, canvas.width - 24, canvas.height - 28);
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 24, canvas.width - 44, canvas.height - 48);

  const chars = Array.from(text);
  ctx.font = 'bold 94px "KaiTi", "STKaiti", "FangSong", "SimSun", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const startY = 118;
  const stepY = (canvas.height - 236) / Math.max(1, chars.length - 1);
  chars.forEach((ch, idx) => {
    const cy = startY + idx * stepY;
    ctx.fillStyle = 'rgba(32, 4, 4, 0.45)';
    ctx.fillText(ch, canvas.width * 0.5 + 3, cy + 4);
    ctx.fillStyle = '#ffe28a';
    ctx.fillText(ch, canvas.width * 0.5, cy);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function buildNoticeBoardTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 640;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#9e1918';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#efd07a';
  ctx.lineWidth = 10;
  ctx.strokeRect(18, 18, canvas.width - 36, canvas.height - 36);

  ctx.fillStyle = '#ffe596';
  ctx.font = 'bold 58px "SimHei", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('入 校 温 馨 提 示', canvas.width * 0.5, 108, 410);

  ctx.fillStyle = 'rgba(255, 229, 150, 0.45)';
  ctx.fillRect(54, 138, canvas.width - 108, 3);

  ctx.fillStyle = '#fff5db';
  ctx.font = 'bold 31px "Microsoft YaHei", sans-serif';
  const lines = [
    '一、师生请走东侧人脸识别通道',
    '二、外来访客请于门卫室登记',
    '三、机动车辆进出减速慢行',
    '四、校门黄色网格线内严禁停车',
  ];
  lines.forEach((line, i) => {
    ctx.fillText(line, canvas.width * 0.5, 225 + i * 86, 438);
  });

  ctx.fillStyle = '#ffd97d';
  ctx.font = 'bold 28px "KaiTi", "Microsoft YaHei", serif';
  ctx.fillText('常德市鼎城区第一中学 保卫科', canvas.width * 0.5, 575);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

type BucketKey =
  | 'whiteGranite'
  | 'darkGranite'
  | 'asphalt'
  | 'darkSteel'
  | 'stainless'
  | 'goldBrass'
  | 'crimson'
  | 'hazardYellow'
  | 'roadWhite'
  | 'warmLamp'
  | 'screenGlow';

/**
 * Saltline 级高精度常德市鼎城区第一中学南正大门（全代码微缩构件拼装 + GPU 1024px PBR 标杆）：
 * - 1:1 还原白色干挂花岗岩双塔门楼、东侧人行分界柱、14.2m 横梁、「常德市鼎城区第一中学」红字石匾、13 支迎风彩旗与红联
 * - 全部石材、线脚、金属框采用 45° 倒角高光几何体 (createChamferBox) + 顶点环境光遮蔽 (AO)
 * - 双塔底层为真实通透玻璃值班室（内置办公桌、发光安防监控屏、转椅、顶灯；外挂分体空调外机与镀锌雨落水管）
 * - 门前配置中央道闸安全岛 + 起落杆 + 车牌识别监控柱、东侧 4 组不锈钢人脸识别翼闸、多构件精雕石狮子、防撞石球与黄色网格禁停线
 * - 按材质桶自动合并为极少量批次，60 FPS 零额外卡顿
 */
export class MainGateBuilder {
  public readonly root = new THREE.Group();
  public readonly colliders: ColliderBox[] = [];
  public readonly meshes: THREE.Object3D[] = [];

  private readonly warmLampMat: THREE.MeshStandardMaterial;
  private readonly screenGlowMat: THREE.MeshBasicMaterial;
  private readonly glassMat: THREE.MeshPhysicalMaterial;
  private readonly acrylicMat: THREE.MeshPhysicalMaterial;
  private readonly disposables: Array<{ dispose: () => void }> = [];

  // 校门中心世界坐标：严格对齐卫星图 px=389, py=405 -> x = -40.7, z = +95.975
  // 局部坐标约定：+X 向东（面向大门时的右侧），+Z 向南（门外朝向玩家出生点），-Z 向北（校内）
  private readonly gateX = (389.0 - 463.0) * 0.55;
  private readonly gateZ = (405.0 - 230.5) * 0.55;
  // 对齐 ground_main_gate_plaza 广场顶面标高 0.12m
  private readonly baseY = 0.12;

  private readonly facadeLights: THREE.Light[] = [];
  private readonly facadeEmitters = new Set<THREE.MeshStandardMaterial>();

  constructor(scene: THREE.Scene, pbr: ProceduralPBR, gpuPbr: GpuPBRGenerator, architecture?: THREE.Group) {
    this.root.name = 'SaltlineMainGateRoot';
    this.root.position.set(this.gateX, 0, this.gateZ);

    const buckets = new Map<BucketKey, THREE.BufferGeometry[]>();
    const addPart = (
      bucket: BucketKey,
      rawGeo: THREE.BufferGeometry,
      tx: number,
      ty: number,
      tz: number,
      rx = 0,
      ry = 0,
      rz = 0,
      aoFn?: (x: number, y: number, z: number) => number,
      tint?: THREE.Color
    ): void => {
      const g = normalizedNonIndexed(rawGeo);
      if (rx !== 0 || ry !== 0 || rz !== 0) {
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
        g.applyMatrix4(m);
      }
      g.translate(tx, ty, tz);
      if (aoFn) {
        bakeVertexColor(g, aoFn, tint);
      } else if (tint) {
        bakeVertexColor(g, tint);
      }
      let arr = buckets.get(bucket);
      if (!arr) {
        arr = [];
        buckets.set(bucket, arr);
      }
      arr.push(g);
    };

    const addBox = (
      bucket: BucketKey,
      w: number,
      h: number,
      d: number,
      cx: number,
      bottomY: number,
      cz: number,
      bevel = 0.016,
      tile = 2.4,
      aoFn?: (x: number, y: number, z: number) => number,
      tint?: THREE.Color
    ): void => {
      const geo = createChamferBox(w, h, d, bevel, tile);
      addPart(bucket, geo, cx, bottomY + h * 0.5, cz, 0, 0, 0, aoFn, tint);
    };

    const y0 = this.baseY;
    const towerAO = (_x: number, y: number, _z: number): number => {
      const ground = 0.74 + 0.26 * THREE.MathUtils.smoothstep(y, y0, y0 + 1.35);
      const cornice = 1.0 - 0.14 * THREE.MathUtils.smoothstep(y, y0 + 6.1, y0 + 6.75);
      return ground * cornice;
    };

    const glassGeos: THREE.BufferGeometry[] = [];
    const acrylicGeos: THREE.BufferGeometry[] = [];

    if (architecture) {
      this.attachBlenderGate(architecture, pbr);
    } else {
      // =========================================================================
      // 1. 东西两侧 7.5m 白色干挂花岗岩双塔门楼（底层通透玻璃门卫值班室 + 顶部内凹顶井）
      // =========================================================================
      const tw = 4.6;
      const td = 5.4;
      const hw = tw * 0.5;
      const hd = td * 0.5;

      for (const side of [-1, 1]) {
        // side = -1 西塔 (localX = -9.2)，side = +1 东塔 (localX = +9.2)
        const tx = side * 9.2;
        const innerSign = -side; // 朝向中央通道的一侧 (+1 for West, -1 for East)

        // 1A. 三层倒角深灰芝麻黑花岗岩须弥座勒脚 (y0 .. y0 + 0.50)
        addBox('darkGranite', tw + 0.34, 0.18, td + 0.34, tx, y0 - 0.04, 0, 0.024, 2.2, towerAO);
        addBox('darkGranite', tw + 0.18, 0.28, td + 0.18, tx, y0 + 0.14, 0, 0.02, 2.2, towerAO);
        addBox('whiteGranite', tw + 0.24, 0.08, td + 0.24, tx, y0 + 0.42, 0, 0.014, 2.2, towerAO);

        // 1B. 一层通透门卫室四根宽厚干挂白石转角壁柱 (y0 + 0.50 .. y0 + 3.35)
        //     注意：靠通道内侧前角柱留宽至 1.25m 以便庄重悬挂南立面大红竖幅对联！
        const sillY = y0 + 1.18;
        const winTopY = y0 + 2.86;
        const pilH = 2.85;

        const innerCornerW = 1.28;
        const outerCornerW = 0.72;
        const cornerD = 0.76;

        const outerColX = tx + side * (hw - outerCornerW * 0.5);
        const innerColX = tx - side * (hw - innerCornerW * 0.5);

        // 南北四角壁柱
        addBox('whiteGranite', outerCornerW, pilH, cornerD, outerColX, y0 + 0.50, hd - cornerD * 0.5, 0.018, 2.4, towerAO);
        addBox('whiteGranite', outerCornerW, pilH, cornerD, outerColX, y0 + 0.50, -hd + cornerD * 0.5, 0.018, 2.4, towerAO);
        addBox('whiteGranite', innerCornerW, pilH, cornerD, innerColX, y0 + 0.50, hd - cornerD * 0.5, 0.018, 2.4, towerAO);
        addBox('whiteGranite', innerCornerW, pilH, cornerD, innerColX, y0 + 0.50, -hd + cornerD * 0.5, 0.018, 2.4, towerAO);

        // 外侧山墙实墙（供挂载分体空调外机）
        addBox('whiteGranite', 0.26, pilH, td - cornerD * 2 + 0.08, tx + side * (hw - 0.15), y0 + 0.50, 0, 0.014, 2.4, towerAO);

        // 南、北立面观察窗下墙裙 + 外挑花岗岩窗台压顶
        const fbWinCenterX = tx + side * ((innerCornerW - outerCornerW) * 0.25);
        const fbWinW = tw - innerCornerW - outerCornerW + 0.04;
        for (const zSign of [1, -1]) {
          const wz = zSign * (hd - 0.14);
          addBox('whiteGranite', fbWinW, sillY - (y0 + 0.50), 0.24, fbWinCenterX, y0 + 0.50, wz, 0.014, 2.4, towerAO);
          addBox('darkGranite', fbWinW + 0.12, 0.08, 0.34, fbWinCenterX, sillY, wz + zSign * 0.03, 0.012, 2.0);
          addBox('whiteGranite', fbWinW, y0 + 3.35 - winTopY, 0.26, fbWinCenterX, winTopY, wz, 0.014, 2.4, towerAO);
          // 断桥铝窗框外框与中梃
          addBox('darkSteel', fbWinW, 0.06, 0.10, fbWinCenterX, sillY + 0.08, wz, 0.006, 1.0);
          addBox('darkSteel', fbWinW, 0.06, 0.10, fbWinCenterX, winTopY - 0.06, wz, 0.006, 1.0);
          addBox('darkSteel', 0.06, winTopY - sillY - 0.08, 0.10, fbWinCenterX, sillY + 0.08, wz, 0.006, 1.0);

          const gPane = new THREE.BoxGeometry(fbWinW - 0.08, winTopY - sillY - 0.16, 0.02);
          gPane.translate(fbWinCenterX, (sillY + 0.08 + winTopY) * 0.5, wz);
          glassGeos.push(normalizedNonIndexed(gPane));
        }

        // 内侧（朝向车道/闸机侧）大面积执勤观察窗 + 后段钢制门卫室门扇
        const innerWallX = tx + innerSign * (hw - 0.14);
        // 前段观察窗 (z: -0.45 .. +1.92, 宽 2.37m)
        addBox('whiteGranite', 0.24, sillY - (y0 + 0.50), 2.42, innerWallX, y0 + 0.50, 0.72, 0.014, 2.4, towerAO);
        addBox('darkGranite', 0.34, 0.08, 2.48, innerWallX + innerSign * 0.03, sillY, 0.72, 0.012, 2.0);
        addBox('whiteGranite', 0.26, y0 + 3.35 - winTopY, 3.92, innerWallX, winTopY, 0, 0.014, 2.4, towerAO);
        for (const mz of [-0.46, 0.72, 1.90]) {
          addBox('darkSteel', 0.10, winTopY - sillY - 0.08, 0.06, innerWallX, sillY + 0.08, mz, 0.006, 1.0);
        }
        addBox('darkSteel', 0.10, 0.06, 2.40, innerWallX, winTopY - 0.38, 0.72, 0.006, 1.0);

        const innerGlass = new THREE.BoxGeometry(0.02, winTopY - sillY - 0.16, 2.32);
        innerGlass.translate(innerWallX, (sillY + 0.08 + winTopY) * 0.5, 0.72);
        glassGeos.push(normalizedNonIndexed(innerGlass));

        // 后段执勤门洞与带不锈钢防踢板、竖拉手的安全门 (z: -1.92 .. -0.52)
        addBox('darkSteel', 0.14, 2.32, 0.08, innerWallX, y0 + 0.50, -0.54, 0.008, 1.0);
        addBox('darkSteel', 0.14, 2.32, 0.08, innerWallX, y0 + 0.50, -1.88, 0.008, 1.0);
        addBox('darkSteel', 0.14, 0.08, 1.42, innerWallX, y0 + 2.76, -1.21, 0.008, 1.0);
        addBox('whiteGranite', 0.07, 2.24, 1.26, innerWallX - innerSign * 0.02, y0 + 0.52, -1.21, 0.008, 1.8);
        addBox('stainless', 0.02, 0.24, 1.18, innerWallX + innerSign * 0.025, y0 + 0.54, -1.21, 0.003, 0.5);
        addPart(
          'stainless',
          new THREE.CylinderGeometry(0.015, 0.015, 0.36, 8),
          innerWallX + innerSign * 0.06,
          y0 + 1.48,
          -0.74
        );
        // 门口两级花岗岩踏步石
        addBox('darkGranite', 0.38, 0.18, 1.46, innerWallX + innerSign * 0.26, y0, -1.21, 0.014, 1.8);
        addBox('darkGranite', 0.22, 0.34, 1.42, innerWallX + innerSign * 0.14, y0, -1.21, 0.014, 1.8);

        // === 1C. 门卫值班室内部细节家具（透过三面玻璃窗清晰可见！） ===
        // 室内地砖 + 吊顶暖白平板灯
        addBox('darkGranite', tw - 0.45, 0.06, td - 0.45, tx, y0 + 0.48, 0, 0.006, 2.0);
        addBox('warmLamp', 1.25, 0.05, 0.55, tx, y0 + 3.24, 0.35, 0.006, 1.0);
        // L 型执勤办公桌
        addBox('goldBrass', 1.85, 0.06, 0.72, tx + innerSign * 0.45, y0 + 1.22, 1.05, 0.01, 1.2);
        addBox('darkSteel', 0.06, 0.68, 0.66, tx + innerSign * 0.45 - 0.82, y0 + 0.54, 1.05, 0.006, 1.0);
        addBox('darkSteel', 0.06, 0.68, 0.66, tx + innerSign * 0.45 + 0.82, y0 + 0.54, 1.05, 0.006, 1.0);
        // 安防多画面监控发光显示器 + 支架 + 键盘 + 对讲机座
        const monX = tx + innerSign * 0.55;
        addBox('darkSteel', 0.68, 0.42, 0.04, monX, y0 + 1.38, 1.16, 0.008, 0.5);
        addBox('screenGlow', 0.62, 0.36, 0.045, monX, y0 + 1.41, 1.155, 0.004, 0.5);
        addBox('darkSteel', 0.08, 0.14, 0.08, monX, y0 + 1.28, 1.16, 0.005, 0.5);
        addBox('darkSteel', 0.40, 0.022, 0.15, monX, y0 + 1.28, 0.86, 0.004, 0.5);
        // 门卫人体工学转椅
        addBox('darkSteel', 0.52, 0.08, 0.52, monX, y0 + 0.94, 0.36, 0.014, 0.5);
        addBox('darkSteel', 0.48, 0.58, 0.08, monX, y0 + 1.02, 0.10, 0.014, 0.5);
        addPart('stainless', new THREE.CylinderGeometry(0.03, 0.03, 0.40, 8), monX, y0 + 0.72, 0.36);

        // === 1D. 二层干挂白麻花岗岩实心方塔身 + 分层凹槽腰线 + 顶部内凹深色防水顶井 ===
        // (y0 + 3.35 .. y0 + 7.52)
        addBox('whiteGranite', tw + 0.14, 0.14, td + 0.14, tx, y0 + 3.35, 0, 0.016, 2.4, towerAO);
        addBox('whiteGranite', tw, 1.42, td, tx, y0 + 3.49, 0, 0.02, 2.4, towerAO);
        // 深色金属分格凹槽腰线 + 中段石材挑线
        addBox('darkSteel', tw - 0.06, 0.06, td - 0.06, tx, y0 + 4.91, 0, 0.006, 1.5);
        addBox('whiteGranite', tw + 0.10, 0.12, td + 0.10, tx, y0 + 4.97, 0, 0.016, 2.4, towerAO);
        addBox('whiteGranite', tw, 1.38, td, tx, y0 + 5.09, 0, 0.02, 2.4, towerAO);

        // 塔冠双层外挑檐口线脚 (y0 + 6.47 .. y0 + 6.75)
        addBox('whiteGranite', tw + 0.22, 0.14, td + 0.22, tx, y0 + 6.47, 0, 0.018, 2.4);
        addBox('whiteGranite', tw + 0.34, 0.14, td + 0.34, tx, y0 + 6.61, 0, 0.02, 2.4);

        // 航拍标志性：四周白色女儿墙围合的深黑防水内凹顶井 (y0 + 6.75 .. y0 + 7.52)
        addBox('asphalt', tw - 0.84, 0.12, td - 0.84, tx, y0 + 6.75, 0, 0.01, 2.0);
        const paraT = 0.44;
        const paraH = 0.76;
        addBox('whiteGranite', tw + 0.12, paraH, paraT, tx, y0 + 6.75, hd - paraT * 0.5 + 0.06, 0.018, 2.4);
        addBox('whiteGranite', tw + 0.12, paraH, paraT, tx, y0 + 6.75, -hd + paraT * 0.5 - 0.06, 0.018, 2.4);
        addBox('whiteGranite', paraT, paraH, td - paraT * 2 + 0.12, tx - hw + paraT * 0.5 - 0.06, y0 + 6.75, 0, 0.018, 2.4);
        addBox('whiteGranite', paraT, paraH, td - paraT * 2 + 0.12, tx + hw - paraT * 0.5 + 0.06, y0 + 6.75, 0, 0.018, 2.4);
        // 女儿墙顶部深灰铝合金压顶泛水滴水边
        addBox('darkSteel', tw + 0.20, 0.06, paraT + 0.08, tx, y0 + 7.51, hd - paraT * 0.5 + 0.06, 0.008, 1.0);
        addBox('darkSteel', tw + 0.20, 0.06, paraT + 0.08, tx, y0 + 7.51, -hd + paraT * 0.5 - 0.06, 0.008, 1.0);
        addBox('darkSteel', paraT + 0.08, 0.06, td + 0.20, tx - hw + paraT * 0.5 - 0.06, y0 + 7.51, 0, 0.008, 1.0);
        addBox('darkSteel', paraT + 0.08, 0.06, td + 0.20, tx + hw - paraT * 0.5 + 0.06, y0 + 7.51, 0, 0.008, 1.0);

        // === 1E. 外山墙分体空调外机（机身 + 风扇网罩 + 扇毂 + 镀锌三角支架 + 冷媒保温管） ===
        const acX = tx + side * (hw + 0.22);
        addBox('whiteGranite', 0.36, 0.64, 0.94, acX, y0 + 2.05, -0.65, 0.018, 1.2);
        addPart(
          'darkSteel',
          new THREE.CylinderGeometry(0.24, 0.24, 0.03, 14),
          acX + side * 0.18,
          y0 + 2.37,
          -0.50,
          0,
          0,
          Math.PI * 0.5
        );
        addPart(
          'stainless',
          new THREE.CylinderGeometry(0.065, 0.065, 0.04, 10),
          acX + side * 0.19,
          y0 + 2.37,
          -0.50,
          0,
          0,
          Math.PI * 0.5
        );
        for (const bz of [-1.02, -0.28]) {
          addBox('stainless', 0.42, 0.04, 0.04, acX - side * 0.02, y0 + 2.01, bz, 0.005, 0.5);
        }
        const hoseCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(acX - side * 0.06, y0 + 2.25, -0.14),
          new THREE.Vector3(acX - side * 0.08, y0 + 2.62, 0.02),
          new THREE.Vector3(tx + side * hw, y0 + 2.95, 0.08),
        ]);
        addPart('darkSteel', new THREE.TubeGeometry(hoseCurve, 10, 0.024, 6, false), 0, 0, 0);

        // === 1F. 背侧镀锌雨落水管 + 溢水雨水斗 + 抱箍卡扣 ===
        const pipeX = tx + side * 1.45;
        addBox('stainless', 0.24, 0.22, 0.20, pipeX, y0 + 6.62, -hd - 0.10, 0.01, 0.5);
        const drainCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(pipeX, y0 + 6.62, -hd - 0.11),
          new THREE.Vector3(pipeX, y0 + 6.32, -hd - 0.08),
          new THREE.Vector3(pipeX, y0 + 0.28, -hd - 0.08),
          new THREE.Vector3(pipeX, y0 + 0.10, -hd - 0.26),
        ]);
        addPart('stainless', new THREE.TubeGeometry(drainCurve, 16, 0.046, 8, false), 0, 0, 0);
        for (const cy of [1.2, 2.7, 4.2, 5.7]) {
          addBox('darkSteel', 0.15, 0.045, 0.12, pipeX, y0 + cy, -hd - 0.06, 0.005, 0.5);
        }

        // === 1G. 南立面内侧立柱大红描金竖幅对联背框 + 柱头暖光壁灯 ===
        const coupletX = tx - side * (hw - 0.64);
        addBox('crimson', 0.76, 3.76, 0.09, coupletX, y0 + 1.38, hd + 0.03, 0.012, 1.5);
        addBox('goldBrass', 0.80, 0.08, 0.11, coupletX, y0 + 5.12, hd + 0.035, 0.008, 1.0);
        addBox('goldBrass', 0.80, 0.08, 0.11, coupletX, y0 + 1.32, hd + 0.035, 0.008, 1.0);
        // 对联上方精致壁灯
        addBox('darkSteel', 0.34, 0.14, 0.18, coupletX, y0 + 5.42, hd + 0.07, 0.008, 0.5);
        addBox('warmLamp', 0.26, 0.06, 0.12, coupletX, y0 + 5.39, hd + 0.08, 0.004, 0.5);

        this.addWorldCollider(`maingate-tower-${side}`, tx, 0, 0, tw + 0.25, 7.6, td + 0.25);
      }

      // 挂载左右竖幅书法对联贴图面（上联居东/右，下联居西/左）
      const eastCoupletTex = buildVerticalCoupletTexture('厚德载物育桃李', pbr.anisotropy);
      const westCoupletTex = buildVerticalCoupletTexture('笃行致远谱华章', pbr.anisotropy);
      this.disposables.push(eastCoupletTex, westCoupletTex);

      const coupletGeo = new THREE.PlaneGeometry(0.66, 3.62);
      this.disposables.push(coupletGeo);
      for (const [side, tex] of [
        [-1, westCoupletTex],
        [1, eastCoupletTex],
      ] as const) {
        const cMat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.42,
          metalness: 0.12,
          emissive: new THREE.Color(0x3a0808),
          emissiveIntensity: 0.22,
        });
        this.disposables.push(cMat);
        const cMesh = new THREE.Mesh(coupletGeo, cMat);
        cMesh.position.set(side * 9.2 - side * (hw - 0.64), y0 + 3.26, hd + 0.082);
        this.root.add(cMesh);
      }

      // =========================================================================
      // 2. 东侧人行通道干挂白石分界立柱 (localX = +4.25, 宽 0.90m, 高 4.50m)
      // =========================================================================
      const divX = 4.25;
      addBox('darkGranite', 1.08, 0.42, 1.88, divX, y0 - 0.02, 0, 0.02, 2.0, towerAO);
      addBox('whiteGranite', 0.90, 4.12, 1.68, divX, y0 + 0.40, 0, 0.018, 2.4, towerAO);
      for (const grooveY of [1.75, 3.10]) {
        addBox('darkSteel', 0.93, 0.045, 1.71, divX, y0 + grooveY, 0, 0.005, 1.0);
      }
      // 分界柱南面访客可视对讲终端
      addBox('darkSteel', 0.26, 0.42, 0.06, divX, y0 + 1.32, 0.86, 0.008, 0.5);
      addBox('screenGlow', 0.18, 0.16, 0.065, divX, y0 + 1.44, 0.862, 0.004, 0.5);
      this.addWorldCollider('maingate-ped-divider', divX, 0, 0, 1.02, 4.6, 1.82);

      // =========================================================================
      // 3. 横跨双塔 14.2m 白色干挂石材主横梁 + 藻井折梁顶灯 + 校名石匾 + 鹅颈射灯
      // =========================================================================
      const beamBottom = y0 + 4.50;
      const beamW = 14.2;
      const beamD = 2.84;
      const beamAO = (_x: number, y: number, _z: number): number =>
        0.70 + 0.30 * THREE.MathUtils.smoothstep(y, beamBottom, beamBottom + 1.45);

      // 底部前后主纵梁 + 7 道横向井字肋梁（从门下抬头经过时有真实建筑藻井结构纵深！）
      addBox('whiteGranite', beamW, 0.36, 0.42, 0, beamBottom, beamD * 0.5 - 0.21, 0.018, 2.4, beamAO);
      addBox('whiteGranite', beamW, 0.36, 0.42, 0, beamBottom, -beamD * 0.5 + 0.21, 0.018, 2.4, beamAO);
      for (let rx = -6.0; rx <= 6.01; rx += 2.0) {
        addBox('whiteGranite', 0.30, 0.30, beamD - 0.6, rx, beamBottom + 0.04, 0, 0.014, 2.4, beamAO);
      }

      // 门梁主体白麻干挂石材箱体 + 上下挑檐压线 + 顶部深色防水槽
      addBox('whiteGranite', beamW, 1.54, beamD, 0, beamBottom + 0.34, 0, 0.022, 2.4, beamAO);
      addBox('darkSteel', beamW + 0.04, 0.05, beamD + 0.04, 0, beamBottom + 0.34, 0, 0.006, 1.5);
      addBox('whiteGranite', beamW + 0.24, 0.16, beamD + 0.24, 0, beamBottom + 1.88, 0, 0.018, 2.4);
      addBox('darkSteel', beamW + 0.30, 0.06, beamD + 0.30, 0, beamBottom + 2.04, 0, 0.008, 1.0);
      addBox('asphalt', beamW - 0.6, 0.08, beamD - 0.6, 0, beamBottom + 2.02, 0, 0.008, 2.0);

      // 横梁底面 6 盏嵌入式金属筒灯（深灰铝灯杯 + 暖白发光灯芯）
      for (const lx of [-5.0, -3.0, -1.0, 1.0, 3.0, 5.0]) {
        addPart('darkSteel', new THREE.CylinderGeometry(0.24, 0.24, 0.08, 14), lx, beamBottom + 0.32, 0);
        addPart('warmLamp', new THREE.CylinderGeometry(0.18, 0.18, 0.09, 14), lx, beamBottom + 0.30, 0);
      }

      // 正面「常德市鼎城区第一中学」立体石匾外框 + 描金内衬框 + 5 盏鹅颈洗墙射灯
      const signCenterY = beamBottom + 1.12;
      const signFaceZ = beamD * 0.5 + 0.06;
      addBox('darkSteel', 12.16, 1.44, 0.14, 0, signCenterY - 0.72, signFaceZ - 0.04, 0.014, 1.5);
      addBox('goldBrass', 11.96, 1.28, 0.16, 0, signCenterY - 0.64, signFaceZ - 0.02, 0.01, 1.5);
      for (const sx of [-4.8, -2.4, 0.0, 2.4, 4.8]) {
        addBox('darkSteel', 0.07, 0.07, 0.46, sx, beamBottom + 1.96, signFaceZ + 0.18, 0.006, 0.5);
        addBox('darkSteel', 0.22, 0.09, 0.16, sx, beamBottom + 1.90, signFaceZ + 0.38, 0.006, 0.5);
        addBox('warmLamp', 0.16, 0.04, 0.10, sx, beamBottom + 1.87, signFaceZ + 0.38, 0.004, 0.5);
      }

      const signGeo = new THREE.PlaneGeometry(11.76, 1.16);
      // pbr.gateSignMap 为 flipY=false，翻转平面 V 坐标确保书法大字正立清晰
      const signUv = signGeo.getAttribute('uv');
      for (let i = 0; i < signUv.count; i++) {
        signUv.setY(i, 1 - signUv.getY(i));
      }
      const signMat = new THREE.MeshStandardMaterial({
        map: pbr.gateSignMap,
        normalMap: gpuPbr.whiteGranite.normalMap,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughness: 0.52,
        metalness: 0.08,
        emissive: new THREE.Color(0x2c1614),
        emissiveIntensity: 0.18,
      });
      this.disposables.push(signGeo, signMat);
      const signMesh = new THREE.Mesh(signGeo, signMat);
      signMesh.position.set(0, signCenterY, signFaceZ + 0.07);
      this.root.add(signMesh);

      // =========================================================================
      // 4. 横梁顶部 13 支迎风飘扬彩旗 + 中央高耸五星红旗（GPU 顶点风场动画）
      // =========================================================================
      const flagPalette = [
        0xf2c12e, // 0: 黄
        0x2979d8, // 1: 蓝
        0xd92626, // 2: 红
        0xe85d9c, // 3: 粉
        0x22b5b8, // 4: 青
      ];
      // 实景顺序：黄、蓝、红、粉、蓝、黄、【中红旗】、粉、蓝、红、青、红、青
      const flagOrder = [0, 1, 2, 3, 1, 0, -1, 3, 1, 2, 4, 2, 4];
      const sideFlagGeos: THREE.BufferGeometry[] = [];
      const flagBaseY = beamBottom + 2.10;
      const flagZ = 0.52;

      flagOrder.forEach((palIdx, idx) => {
        const fx = (idx - 6) * 1.04;
        const isCenter = idx === 6;
        const poleH = isCenter ? 3.55 : 2.22;

        // 旗杆金属法兰底座 + 锥度不锈钢杆 + 鎏金顶珠
        addPart('darkSteel', new THREE.CylinderGeometry(0.11, 0.13, 0.08, 10), fx, flagBaseY + 0.04, flagZ);
        addPart(
          'stainless',
          new THREE.CylinderGeometry(0.022, 0.036, poleH, 10),
          fx,
          flagBaseY + poleH * 0.5,
          flagZ
        );
        addPart('goldBrass', new THREE.SphereGeometry(0.055, 10, 8), fx, flagBaseY + poleH + 0.04, flagZ);

        const fw = isCenter ? 1.48 : 0.78;
        const fh = isCenter ? 0.98 : 1.18;
        const clothGeo = new THREE.PlaneGeometry(fw, fh, 10, 6);
        // 将 uv.x 保留为 [0..1]（0 在旗杆侧，1 在自由飘扬端），供风场着色器按悬臂梁幅度摆动
        clothGeo.translate(fx + fw * 0.5 + 0.025, flagBaseY + poleH - fh * 0.52, flagZ);

        if (isCenter) {
          const centerFlagMat = new THREE.MeshStandardMaterial({
            map: pbr.flagMap,
            roughness: 0.72,
            metalness: 0.04,
            side: THREE.DoubleSide,
          });
          this.injectFlagWindShader(centerFlagMat, pbr, 0.0);
          this.disposables.push(clothGeo, centerFlagMat);
          const centerFlagMesh = new THREE.Mesh(clothGeo, centerFlagMat);
          centerFlagMesh.castShadow = true;
          this.root.add(centerFlagMesh);
        } else {
          const normCloth = normalizedNonIndexed(clothGeo);
          bakeVertexColor(normCloth, new THREE.Color(flagPalette[palIdx]));
          sideFlagGeos.push(normCloth);
        }
      });

      if (sideFlagGeos.length > 0) {
        const mergedSideFlags = mergeGeometries(sideFlagGeos, false);
        sideFlagGeos.forEach((g) => g.dispose());
        const sideFlagMat = new THREE.MeshStandardMaterial({
          roughness: 0.72,
          metalness: 0.04,
          vertexColors: true,
          side: THREE.DoubleSide,
        });
        this.injectFlagWindShader(sideFlagMat, pbr, 1.3);
        this.disposables.push(mergedSideFlags, sideFlagMat);
        const sideFlagMesh = new THREE.Mesh(mergedSideFlags, sideFlagMat);
        sideFlagMesh.castShadow = true;
        this.root.add(sideFlagMesh);
      }

    }

    // =========================================================================
    // 5. 穿门柏油沥青主车道铺装 + 门外醒目黄色菱形网格禁停标线
    // =========================================================================
    // 中央双向车行道沥青面 (localX: -6.82 .. +3.72, localZ: -4.8 .. +10.2)
    const roadCenterX = -1.55;
    const roadW = 10.54;
    addBox('asphalt', roadW, 0.022, 15.0, roadCenterX, y0 - 0.004, 2.7, 0.006, 4.2);
    // 车道两侧花岗岩平缘石（路缘石）
    addBox('darkGranite', 0.24, 0.055, 15.0, roadCenterX - roadW * 0.5 - 0.12, y0 - 0.01, 2.7, 0.01, 2.0);
    addBox('darkGranite', 0.24, 0.055, 15.0, roadCenterX + roadW * 0.5 + 0.12, y0 - 0.01, 2.7, 0.01, 2.0);

    // 门前标志性黄色菱形网格禁停线 (localZ: +4.35 .. +8.75)
    const gridZ = 6.55;
    const gridW = 13.6;
    const gridD = 4.4;
    const markY = y0 + 0.02;
    addBox('hazardYellow', gridW, 0.012, 0.16, -0.3, markY, gridZ - gridD * 0.5, 0.003, 1.0);
    addBox('hazardYellow', gridW, 0.012, 0.16, -0.3, markY, gridZ + gridD * 0.5, 0.003, 1.0);
    addBox('hazardYellow', 0.16, 0.012, gridD, -0.3 - gridW * 0.5, markY, gridZ, 0.003, 1.0);
    addBox('hazardYellow', 0.16, 0.012, gridD, -0.3 + gridW * 0.5, markY, gridZ, 0.003, 1.0);

    // 裁剪在禁停框内部的交叉斜线
    for (let k = -2; k <= 2; k++) {
      const cx = -0.3 + k * 2.25;
      const diagGeo1 = createChamferBox(5.6, 0.011, 0.13, 0.002, 1.0);
      addPart('hazardYellow', diagGeo1, cx, markY + 0.005, gridZ, 0, Math.PI * 0.23, 0);
      const diagGeo2 = createChamferBox(5.6, 0.011, 0.13, 0.002, 1.0);
      addPart('hazardYellow', diagGeo2, cx, markY + 0.005, gridZ, 0, -Math.PI * 0.23, 0);
    }

    // =========================================================================
    // 6. 中央车行安全岛 + 双向智能起落道闸机箱 + 45°迎宾起落杆 + 车牌识别一体机
    //    （岛台位于 localX = -1.55，左右两侧各留出 >4.7m 宽阔车道，丝毫不挡跑位与射击！）
    // =========================================================================
    const islX = -1.55;
    addBox('hazardYellow', 0.78, 0.15, 3.85, islX, y0, 0.0, 0.018, 1.5);
    addBox('darkGranite', 0.66, 0.04, 3.72, islX, y0 + 0.15, 0.0, 0.01, 2.0);
    // 安全岛南北两端 U 型防撞钢管护栏
    for (const endZ of [-1.62, 1.62]) {
      const guardCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(islX - 0.22, y0 + 0.16, endZ),
        new THREE.Vector3(islX - 0.22, y0 + 0.78, endZ),
        new THREE.Vector3(islX + 0.22, y0 + 0.78, endZ),
        new THREE.Vector3(islX + 0.22, y0 + 0.16, endZ),
      ]);
      addPart('hazardYellow', new THREE.TubeGeometry(guardCurve, 12, 0.032, 8, false), 0, 0, 0);
    }

    // 南北双机位智能道闸（东侧入校道闸 + 西侧出校道闸，均呈 46° 高抬迎宾状态）
    for (const [bZ, dirX] of [
      [1.05, 1],
      [-1.05, -1],
    ] as const) {
      addBox('darkSteel', 0.44, 0.10, 0.44, islX, y0 + 0.18, bZ, 0.012, 0.5);
      addBox('crimson', 0.36, 0.96, 0.34, islX, y0 + 0.28, bZ, 0.016, 1.0);
      addBox('darkSteel', 0.38, 0.12, 0.36, islX, y0 + 1.24, bZ, 0.012, 0.5);
      addBox('warmLamp', 0.22, 0.06, 0.04, islX, y0 + 1.12, bZ + 0.18 * Math.sign(bZ), 0.004, 0.5);

      const armAng = Math.PI * 0.25;
      const segLen = 0.58;
      for (let s = 0; s < 6; s++) {
        const dist = 0.28 + s * segLen;
        const ax = islX + dirX * Math.cos(armAng) * dist;
        const ay = y0 + 1.08 + Math.sin(armAng) * dist;
        const armSeg = createChamferBox(segLen, 0.085, 0.042, 0.008, 0.5);
        addPart(
          s % 2 === 0 ? 'crimson' : 'roadWhite',
          armSeg,
          ax,
          ay,
          bZ + 0.20 * Math.sign(bZ),
          0,
          0,
          dirX * armAng
        );
      }

      // 高清车牌识别摄像立柱 + LED 信息屏 + 遮雨罩镜头
      const camZ = bZ + 0.48 * Math.sign(bZ);
      const camX = islX + dirX * 0.16;
      addBox('darkSteel', 0.14, 1.38, 0.12, camX, y0 + 0.18, camZ, 0.01, 0.5);
      addBox('screenGlow', 0.11, 0.32, 0.02, camX, y0 + 0.98, camZ + 0.065 * Math.sign(bZ), 0.004, 0.5);
      addBox('whiteGranite', 0.22, 0.14, 0.32, camX, y0 + 1.56, camZ + 0.04 * Math.sign(bZ), 0.01, 0.5);
      addPart(
        'darkSteel',
        new THREE.CylinderGeometry(0.045, 0.045, 0.06, 10),
        camX,
        y0 + 1.62,
        camZ + 0.20 * Math.sign(bZ),
        Math.PI * 0.5,
        0,
        0
      );
    }
    this.addWorldCollider('maingate-center-island', islX, 0, 0, 0.85, 1.6, 3.9);

    // =========================================================================
    // 7. 东侧人行通道 4 台不锈钢人脸识别翼闸（精准嵌入 +4.7m .. +6.9m 人行通道内）
    // =========================================================================
    const turnstileXs = [4.76, 5.48, 6.20, 6.84];
    turnstileXs.forEach((gx, idx) => {
      const gz = 1.65;
      // 拉丝不锈钢倒角翼闸箱体 + 黑晶刷卡顶盖 + 绿色通行箭头灯
      addBox('stainless', 0.22, 0.96, 1.26, gx, y0, gz, 0.018, 1.0);
      addBox('darkSteel', 0.18, 0.035, 1.18, gx, y0 + 0.96, gz, 0.008, 0.5);
      addBox('screenGlow', 0.10, 0.06, 0.02, gx, y0 + 0.76, gz + 0.635, 0.003, 0.5);

      // 立式人脸识别终端支架与发光识别屏
      addPart('stainless', new THREE.CylinderGeometry(0.022, 0.026, 0.36, 8), gx, y0 + 1.14, gz + 0.42);
      addBox('darkSteel', 0.15, 0.24, 0.03, gx, y0 + 1.30, gz + 0.44, 0.006, 0.5);
      addBox('screenGlow', 0.125, 0.19, 0.034, gx, y0 + 1.32, gz + 0.442, 0.003, 0.5);

      // 半透明蓝色亚克力挡翼（中间主刷脸通道敞开方便通行，两侧通道微合展示细节）
      if (idx === 0 || idx === 2) {
        const wingW = idx === 0 ? 0.24 : 0.12;
        const wing = new THREE.BoxGeometry(wingW, 0.54, 0.022);
        wing.translate(gx + wingW * 0.5 + 0.11, y0 + 0.56, gz);
        acrylicGeos.push(normalizedNonIndexed(wing));
      }
    });

    // =========================================================================
    // 8. 门前精雕花岗岩石狮子一对 + 左侧红色温馨提示立牌 + 防撞石球与铁马护栏
    // =========================================================================
    for (const side of [-1, 1]) {
      const lx = side * 8.15;
      const lz = 3.95;
      if (!architecture) {
        // 须弥座雕花底座
        addBox('darkGranite', 1.36, 0.22, 1.62, lx, y0, lz, 0.02, 1.8, towerAO);
        addBox('whiteGranite', 1.14, 0.46, 1.40, lx, y0 + 0.22, lz, 0.018, 1.8, towerAO);
        addBox('darkGranite', 1.26, 0.14, 1.52, lx, y0 + 0.68, lz, 0.018, 1.8, towerAO);
        // 蹲坐狮身躯干、前胸、双前腿、后臀与上卷狮尾
        const baseLionY = y0 + 0.82;
        addBox('whiteGranite', 0.76, 0.58, 0.92, lx, baseLionY, lz - 0.10, 0.045, 1.5);
        addBox('whiteGranite', 0.82, 0.68, 0.62, lx, baseLionY + 0.28, lz + 0.16, 0.05, 1.5);
        // 左右前肢与脚爪
        for (const legS of [-0.26, 0.26]) {
          addBox('whiteGranite', 0.22, 0.66, 0.24, lx + legS, baseLionY, lz + 0.38, 0.03, 1.2);
          addBox('whiteGranite', 0.25, 0.12, 0.30, lx + legS, baseLionY, lz + 0.46, 0.025, 1.2);
        }
        // 脚下绣球/幼狮圆雕
        addPart(
          'goldBrass',
          new THREE.SphereGeometry(0.14, 12, 10),
          lx - side * 0.24,
          baseLionY + 0.16,
          lz + 0.52
        );
        // 雄狮昂首头部、鬃毛圈、阔口吻部、鼻头与双耳
        addBox('whiteGranite', 0.74, 0.62, 0.58, lx, baseLionY + 0.86, lz + 0.16, 0.055, 1.2);
        addBox('whiteGranite', 0.54, 0.32, 0.34, lx, baseLionY + 0.92, lz + 0.46, 0.04, 1.2);
        addBox('darkGranite', 0.18, 0.10, 0.10, lx, baseLionY + 1.12, lz + 0.62, 0.02, 1.0);
        for (const earS of [-0.32, 0.32]) {
          addBox('whiteGranite', 0.16, 0.22, 0.16, lx + earS, baseLionY + 1.32, lz + 0.12, 0.03, 1.0);
        }
        // 背部卷尾
        addBox('whiteGranite', 0.18, 0.52, 0.18, lx, baseLionY + 0.35, lz - 0.56, 0.035, 1.0);

      }
      this.addWorldCollider(`maingate-lion-${side}`, lx, 0, lz, 1.35, 2.3, 1.6);
    }

    // 西侧石狮旁：红色描金「入校温馨提示」立牌（微倾面向入校视角）
    const nbX = -6.95;
    const nbZ = 4.65;
    addBox('darkSteel', 0.12, 1.62, 0.12, nbX - 0.42, y0, nbZ, 0.01, 0.5);
    addBox('darkSteel', 0.12, 1.62, 0.12, nbX + 0.42, y0, nbZ, 0.01, 0.5);
    addBox('crimson', 0.96, 1.12, 0.07, nbX, y0 + 0.44, nbZ, 0.012, 1.0);
    addBox('goldBrass', 1.02, 0.07, 0.11, nbX, y0 + 1.56, nbZ, 0.008, 1.0);

    const noticeTex = buildNoticeBoardTexture(pbr.anisotropy);
    // 两根立柱内侧间距 0.72 米，金边和文字都放在开口内。
    const noticeGeo = new THREE.PlaneGeometry(0.716, 1.04);
    const noticeMat = new THREE.MeshStandardMaterial({
      map: noticeTex,
      roughness: 0.45,
      metalness: 0.08,
    });
    this.disposables.push(noticeTex, noticeGeo, noticeMat);
    const noticeMesh = new THREE.Mesh(noticeGeo, noticeMat);
    noticeMesh.position.set(nbX, y0 + 1.0, nbZ + 0.04);
    this.root.add(noticeMesh);

    // 两侧外翼防撞花岗岩石球 + 黄色防冲撞铁马护栏
    const bollardXs = [-11.2, -10.0, -8.8, 8.8, 10.0, 11.2];
    for (const bx of bollardXs) {
      const bz = 6.2;
      addPart('darkGranite', new THREE.CylinderGeometry(0.24, 0.27, 0.14, 14), bx, y0 + 0.07, bz);
      addPart('whiteGranite', new THREE.SphereGeometry(0.25, 14, 10), bx, y0 + 0.36, bz);
    }

    for (const barCenterX of [-10.0, 10.0]) {
      const barZ = 5.35;
      addBox('hazardYellow', 2.6, 0.05, 0.05, barCenterX, y0 + 0.92, barZ, 0.008, 0.5);
      addBox('hazardYellow', 2.6, 0.05, 0.05, barCenterX, y0 + 0.22, barZ, 0.008, 0.5);
      for (let px = -1.2; px <= 1.21; px += 0.3) {
        addBox('hazardYellow', 0.035, 0.70, 0.035, barCenterX + px, y0 + 0.22, barZ, 0.005, 0.5);
      }
      for (const legX of [-1.15, 1.15]) {
        addBox('hazardYellow', 0.05, 0.96, 0.05, barCenterX + legX, y0, barZ, 0.008, 0.5);
        addBox('darkSteel', 0.12, 0.04, 0.48, barCenterX + legX, y0, barZ, 0.006, 0.5);
      }
    }

    // =========================================================================
    // 9. 东西两侧连接校园南围墙的铁艺雕花景墙（无缝衔接 Wall_South_West/East ±14.85m）
    // =========================================================================
    for (const side of [-1, 1]) {
      const wingCenterX = side * 13.18;
      const wingW = 3.45;
      addBox('darkGranite', wingW, 0.36, 0.68, wingCenterX, y0 - 0.04, 0, 0.018, 2.0, towerAO);
      addBox('whiteGranite', wingW, 0.72, 0.54, wingCenterX, y0 + 0.32, 0, 0.016, 2.4, towerAO);
      addBox('darkGranite', wingW + 0.08, 0.10, 0.62, wingCenterX, y0 + 1.04, 0, 0.012, 2.0);
      // 上部铁艺透空栏杆 + 描金枪尖
      addBox('darkSteel', wingW, 0.06, 0.08, wingCenterX, y0 + 2.86, 0, 0.008, 1.0);
      addBox('darkSteel', wingW, 0.05, 0.07, wingCenterX, y0 + 1.24, 0, 0.008, 1.0);
      for (let fx = -wingW * 0.44; fx <= wingW * 0.45; fx += 0.24) {
        addBox('darkSteel', 0.028, 1.72, 0.028, wingCenterX + fx, y0 + 1.14, 0, 0.004, 0.5);
        addPart(
          'goldBrass',
          new THREE.ConeGeometry(0.028, 0.11, 6),
          wingCenterX + fx,
          y0 + 2.97,
          0
        );
      }
      this.addWorldCollider(`maingate-wingwall-${side}`, wingCenterX, 0, 0, wingW, 3.2, 0.7);
    }

    // =========================================================================
    // 10. 构建全套高精 GPU PBR 材质并按 Bucket 合并网格
    // =========================================================================
    const whiteGraniteMat = new THREE.MeshStandardMaterial({
      map: gpuPbr.whiteGranite.map,
      normalMap: gpuPbr.whiteGranite.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: gpuPbr.whiteGranite.roughnessMap,
      roughness: 0.7,
      metalness: 0.04,
      envMapIntensity: 1.05,
      vertexColors: true,
    });
    injectWorldDetailShader(whiteGraniteMat, pbr.sharedUniforms, {
      enablePuddles: false,
      groundAOStrength: 0.26,
      macroVariation: 0.07,
    });

    const darkGraniteMat = new THREE.MeshStandardMaterial({
      map: gpuPbr.pavers.map,
      normalMap: gpuPbr.pavers.normalMap,
      normalScale: new THREE.Vector2(1.1, 1.1),
      roughnessMap: gpuPbr.pavers.roughnessMap,
      color: new THREE.Color(0x8c9096),
      roughness: 0.72,
      metalness: 0.06,
      vertexColors: true,
    });
    injectWorldDetailShader(darkGraniteMat, pbr.sharedUniforms, {
      enablePuddles: true,
      groundAOStrength: 0.24,
      macroVariation: 0.08,
    });

    const asphaltMat = new THREE.MeshStandardMaterial({
      map: gpuPbr.asphalt.map,
      normalMap: gpuPbr.asphalt.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: gpuPbr.asphalt.roughnessMap,
      roughness: 0.95,
      metalness: 0,
      vertexColors: true,
    });
    injectWorldDetailShader(asphaltMat, pbr.sharedUniforms, {
      asphalt: true,
      enablePuddles: true,
      groundAOStrength: 0.14,
      macroVariation: 0.12,
    });

    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x232830),
      normalMap: gpuPbr.concrete.normalMap,
      normalScale: new THREE.Vector2(0.25, 0.25),
      roughness: 0.4,
      metalness: 0.78,
      envMapIntensity: 1.45,
      vertexColors: true,
    });

    const stainlessMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc8d0d8),
      roughness: 0.24,
      metalness: 0.9,
      envMapIntensity: 1.75,
      vertexColors: true,
    });

    const goldBrassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xdba948),
      roughness: 0.28,
      metalness: 0.84,
      envMapIntensity: 1.8,
      vertexColors: true,
    });

    const crimsonMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xa81c1a),
      roughness: 0.42,
      metalness: 0.16,
      vertexColors: true,
    });

    const hazardYellowMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe6b422),
      normalMap: gpuPbr.asphalt.normalMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      roughness: 0.58,
      metalness: 0.1,
      vertexColors: true,
    });
    // 只有地上的禁停线跟随沥青颗粒磨损，同材质的栏杆和安全岛保持原漆。
    hazardYellowMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPaint;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vPaint = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPaint;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec2 chipped = texture2D(normalMap, vPaint.xz * 0.34).rg;
          float painted = 1.0 - smoothstep(0.035, 0.105, length(chipped - 0.5));
          if (vPaint.y < 0.165 && vPaint.z > 100.0) {
            diffuseColor.rgb = mix(vec3(0.107, 0.092, 0.078), diffuseColor.rgb, 0.18 + 0.73 * painted);
          }`);
    };

    const roadWhiteMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf2f4f7),
      roughness: 0.48,
      metalness: 0.08,
      vertexColors: true,
    });

    this.warmLampMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xfff4dc),
      emissive: new THREE.Color(0xffbe58),
      emissiveIntensity: 0.35,
      roughness: 0.24,
      vertexColors: true,
    });

    this.screenGlowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x52e3f2),
      vertexColors: true,
    });

    this.glassMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0x9bc4de),
      transparent: true,
      opacity: 0.34,
      roughness: 0.06,
      metalness: 0.14,
      reflectivity: 0.92,
      envMapIntensity: 2.0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.acrylicMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(0x3ba6ff),
      transparent: true,
      opacity: 0.48,
      roughness: 0.08,
      metalness: 0.1,
      envMapIntensity: 1.6,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const matMap: Record<BucketKey, THREE.Material> = {
      whiteGranite: whiteGraniteMat,
      darkGranite: darkGraniteMat,
      asphalt: asphaltMat,
      darkSteel: darkSteelMat,
      stainless: stainlessMat,
      goldBrass: goldBrassMat,
      crimson: crimsonMat,
      hazardYellow: hazardYellowMat,
      roadWhite: roadWhiteMat,
      warmLamp: this.warmLampMat,
      screenGlow: this.screenGlowMat,
    };

    Object.values(matMap).forEach((m) => this.disposables.push(m));
    this.disposables.push(this.glassMat, this.acrylicMat);

    const groundOnlyBuckets = new Set<BucketKey>(['asphalt', 'hazardYellow']);
    for (const [key, geoList] of buckets.entries()) {
      if (geoList.length === 0) continue;
      const merged = mergeGeometries(geoList, false);
      geoList.forEach((g) => g.dispose());
      this.disposables.push(merged);

      const mesh = new THREE.Mesh(merged, matMap[key]);
      mesh.name = `MainGate_Merged_${key}`;
      mesh.castShadow = !groundOnlyBuckets.has(key) && key !== 'warmLamp' && key !== 'screenGlow';
      mesh.receiveShadow = true;
      this.root.add(mesh);
      this.meshes.push(mesh);
    }

    if (glassGeos.length > 0) {
      const mergedGlass = mergeGeometries(glassGeos, false);
      glassGeos.forEach((g) => g.dispose());
      this.disposables.push(mergedGlass);

      const glassMesh = new THREE.Mesh(mergedGlass, this.glassMat);
      glassMesh.name = 'MainGate_Guardhouse_Glass';
      glassMesh.renderOrder = 2;
      this.root.add(glassMesh);
    }

    if (acrylicGeos.length > 0) {
      const mergedAcrylic = mergeGeometries(acrylicGeos, false);
      acrylicGeos.forEach((g) => g.dispose());
      this.disposables.push(mergedAcrylic);

      const acrylicMesh = new THREE.Mesh(mergedAcrylic, this.acrylicMat);
      acrylicMesh.name = 'MainGate_Turnstile_Flaps';
      acrylicMesh.renderOrder = 3;
      this.root.add(acrylicMesh);
    }

    scene.add(this.root);
  }

  private attachBlenderGate(model: THREE.Group, pbr: ProceduralPBR): void {
    model.position.y = this.baseY;
    this.root.add(model);
    const flags = new Set<THREE.MeshStandardMaterial>();
    model.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      this.meshes.push(obj);
      obj.receiveShadow = true;
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      obj.castShadow = materials.every((mat) => !mat.transparent);
      for (const mat of materials) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (mat.name.startsWith('SG_Flag_')) flags.add(mat);
        if (mat.name === 'SG_Lantern' || mat.name === 'SG_Diffuser') this.facadeEmitters.add(mat);
      }
    });
    for (const mat of flags) this.injectFlagWindShader(mat, pbr, 0.7);

    for (const side of [-1, 1]) {
      const x = side * 9.2;
      this.addWorldCollider(`maingate-tower-${side}`, x, 0, 0, 4.86, 7.95, 5.62);
      const lamp = new THREE.PointLight(0xffc38a, 0, 10, 2);
      lamp.position.set(x, 4.1, 4.1);
      this.root.add(lamp);
      this.facadeLights.push(lamp);
    }
    this.addWorldCollider('maingate-ped-divider', 4.25, 0, 0, 1.04, 4.85, 1.78);
    const signLamp = new THREE.SpotLight(0xffdcac, 0, 16, 1.15, 0.8, 2);
    signLamp.position.set(0, 7.8, 6.1);
    signLamp.target.position.set(0, 5.7, 1.5);
    this.root.add(signLamp, signLamp.target);
    this.facadeLights.push(signLamp);
  }

  private injectFlagWindShader(
    mat: THREE.MeshStandardMaterial,
    pbr: ProceduralPBR,
    phaseOffset: number
  ): void {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = pbr.sharedUniforms.uTime;
      shader.uniforms.uPhase = { value: phaseOffset };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;
           uniform float uPhase;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float flutterMask = clamp(uv.x, 0.0, 1.0);
           float wave1 = sin(uTime * 4.2 + transformed.x * 2.3 + uPhase) * 0.09;
           float wave2 = cos(uTime * 7.1 + transformed.y * 3.4 - transformed.x * 1.7) * 0.035;
           transformed.z += (wave1 + wave2) * flutterMask;
           transformed.y -= 0.025 * flutterMask * flutterMask;`
        );
    };
    mat.customProgramCacheKey = () => `maingate-flag-wind-${phaseOffset.toFixed(1)}`;
  }

  private addWorldCollider(
    id: string,
    localCx: number,
    bottomY: number,
    localCz: number,
    w: number,
    h: number,
    d: number
  ): void {
    const wx = this.gateX + localCx;
    const wz = this.gateZ + localCz;
    this.colliders.push({
      id,
      box: new THREE.Box3(
        new THREE.Vector3(wx - w * 0.5, bottomY, wz - d * 0.5),
        new THREE.Vector3(wx + w * 0.5, bottomY + h, wz + d * 0.5)
      ),
    });
  }

  public applyMode(mode: GameMode): void {
    const isNight = mode === 'night';
    this.warmLampMat.emissiveIntensity = isNight ? 3.5 : 0.28;
    for (const light of this.facadeLights) {
      light.intensity = isNight ? (light instanceof THREE.SpotLight ? 47 : 14) : 0;
    }
    for (const material of this.facadeEmitters) material.emissiveIntensity = isNight ? 3.3 : 0.22;
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}

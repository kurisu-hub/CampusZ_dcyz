import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GameMode } from '../types';
import { InteractiveLawn } from './InteractiveLawn';
import type { ProceduralPBR } from './ProceduralPBR';

function pxToWorldXZ(px: number, py: number): { x: number; z: number } {
  return {
    x: (px - 463.0) * 0.55,
    z: (py - 230.5) * 0.55,
  };
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface TreePlacement {
  x: number;
  z: number;
  scale: number;
  yaw: number;
}

/**
 * 校园高精植被与飘扬校旗系统：
 * - 多叉分枝树干（法线贴图树皮）+ 镂空交叉叶簇树冠（GPU 风吹微动 + 斑驳树影）
 * - 花园与绿地 3D 摇曳草丛（InstancedMesh 高性能渲染）
 * - 正大门与校训石旁的有机灌木花丛
 * - 旗杆顶部随风飘扬的 3D 布料校旗（行波顶点着色器）
 */
export class VegetationSystem {
  private readonly root = new THREE.Group();
  private readonly pbr: ProceduralPBR;

  private trunkMesh!: THREE.InstancedMesh;
  private canopyMesh!: THREE.InstancedMesh;
  private grassMesh!: THREE.InstancedMesh;
  private flagMesh!: THREE.Mesh;
  private readonly interactiveLawn: InteractiveLawn;

  private readonly windUniforms = {
    uTime: { value: 0 },
    uNightDim: { value: 0 },
  };

  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(scene: THREE.Scene, pbr: ProceduralPBR, environment: readonly THREE.Object3D[]) {
    this.pbr = pbr;
    this.root.name = 'CampusVegetationRoot';

    const min = pxToWorldXZ(174, 232);
    const max = pxToWorldXZ(378, 397);
    this.interactiveLawn = new InteractiveLawn(this.root, new THREE.Box2(
      new THREE.Vector2(min.x, min.z),
      new THREE.Vector2(max.x, max.z)
    ), environment, this.windUniforms.uTime);
    this.disposables.push(this.interactiveLawn);
    this.buildTreesAndShrubs();
    this.buildGrassTufts();
    this.buildAnimatedFlag();

    scene.add(this.root);
  }

  private buildTreesAndShrubs(): void {
    const rand = seededRand(202612);
    const placements: TreePlacement[] = [];

    const addTreePx = (px: number, py: number, scale: number): void => {
      const { x, z } = pxToWorldXZ(px, py);
      placements.push({ x, z, scale, yaw: rand() * Math.PI * 2 });
    };

    // 1. 南围墙林荫带（正大门区域 x: 356..422 留空不挡门）
    for (let x = 25; x < 860; x += 22) {
      if (x >= 356 && x <= 422) continue;
      addTreePx(x + (rand() - 0.5) * 7, 398 + (rand() - 0.5) * 5, 0.95 + rand() * 0.35);
    }

    // 2. 北侧林带
    for (let x = 30; x < 820; x += 28) {
      addTreePx(x + (rand() - 0.5) * 8, 54 + (rand() - 0.5) * 4, 0.85 + rand() * 0.3);
    }

    // 3. 主教学楼南侧大花园树林（避开中心凉亭广场、进门广场与东西步道）
    for (let x = 184; x < 360; x += 22) {
      for (let y = 268; y < 382; y += 24) {
        if (x >= 240 && x <= 308 && y >= 262 && y <= 312) continue;
        if (x >= 264 && x <= 286 && y >= 292) continue;
        if (y >= 274 && y <= 298 && x >= 298) continue;
        addTreePx(x + (rand() - 0.5) * 8, y + (rand() - 0.5) * 8, 0.92 + rand() * 0.42);
      }
    }

    // 4. 科技楼前花园与水池周边点缀绿树
    const gardenTrees: Array<[number, number]> = [
      [182, 128], [182, 160], [260, 132], [262, 168],
      [356, 134], [358, 168], [112, 128], [138, 152],
    ];
    for (const [gx, gy] of gardenTrees) {
      addTreePx(gx, gy, 0.92 + rand() * 0.32);
    }

    // 5. 中轴林荫道 & 篮球场西侧行道树
    for (let y = 85; y < 385; y += 32) {
      if (y >= 235 && y <= 262) continue;
      addTreePx(376, y, 0.95 + rand() * 0.15);
      addTreePx(510, y, 0.95 + rand() * 0.15);
    }

    // === A. 构建带 4 根斜向主枝的多叉树干几何体 ===
    const trunkParts: THREE.BufferGeometry[] = [];
    const mainTrunk = new THREE.CylinderGeometry(0.16, 0.28, 3.3, 8, 2);
    mainTrunk.translate(0, 1.65, 0);
    trunkParts.push(mainTrunk);

    const rootFlare = new THREE.CylinderGeometry(0.28, 0.42, 0.55, 8);
    rootFlare.translate(0, 0.27, 0);
    trunkParts.push(rootFlare);

    const branchAngles = [0.2, 1.75, 3.3, 4.9];
    branchAngles.forEach((ang, idx) => {
      const len = 1.65 + (idx % 2) * 0.35;
      const br = new THREE.CylinderGeometry(0.06, 0.13, len, 6);
      br.translate(0, len * 0.5, 0);
      br.rotateZ(0.55 + (idx % 2) * 0.12);
      br.rotateY(ang);
      br.translate(0, 2.35 + (idx % 2) * 0.3, 0);
      trunkParts.push(br);
    });

    const trunkGeo = mergeGeometries(trunkParts, false);
    trunkParts.forEach((g) => g.dispose());
    this.disposables.push(trunkGeo);

    const trunkMat = new THREE.MeshStandardMaterial({
      map: this.pbr.bark.map,
      normalMap: this.pbr.bark.normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: this.pbr.bark.roughnessMap,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.disposables.push(trunkMat);

    this.trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, placements.length);
    this.trunkMesh.castShadow = true;
    this.trunkMesh.receiveShadow = true;
    this.trunkMesh.name = 'no_collider_TreeTrunks';

    const dummy = new THREE.Object3D();
    placements.forEach((p, idx) => {
      dummy.position.set(p.x, 0, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, p.scale, p.scale);
      dummy.updateMatrix();
      this.trunkMesh.setMatrixAt(idx, dummy.matrix);
    });
    this.trunkMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.trunkMesh);

    // === B. 构建由多张交叉镂空叶簇组成的立体蓬松树冠（+ 大门/校训石灌木丛） ===
    // 交叉双面片叶簇单元（兼顾多角度立体感与 WebGL 填充率性能）
    const p1 = new THREE.PlaneGeometry(2.25, 2.25);
    const p2 = new THREE.PlaneGeometry(2.25, 2.25);
    p2.rotateY(Math.PI * 0.5);
    const clusterGeo = mergeGeometries([p1, p2], false);
    p1.dispose();
    p2.dispose();
    this.disposables.push(clusterGeo);

    const canopyMat = new THREE.MeshStandardMaterial({
      map: this.pbr.leafClusterMap,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.8,
      metalness: 0.0,
    });

    // GPU 微风摇曳顶点动画
    canopyMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec4 instOrigin = vec4(0.0, 0.0, 0.0, 1.0);
           #ifdef USE_INSTANCING
             instOrigin = instanceMatrix * instOrigin;
           #endif
           float phase = instOrigin.x * 0.23 + instOrigin.z * 0.19;
           float sway = sin(uTime * 1.65 + phase) * 0.085 + sin(uTime * 3.1 + phase * 1.7) * 0.03;
           transformed.x += sway * (uv.y * 0.8 + 0.2);
           transformed.z += cos(uTime * 1.35 + phase) * 0.055 * (uv.y * 0.8 + 0.2);`
        );
    };
    canopyMat.customProgramCacheKey = () => 'campus-foliage-wind';
    this.disposables.push(canopyMat);

    // 树冠深度材质，确保地面投射真实镂空树叶斑驳阴影！
    const canopyDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: this.pbr.leafClusterMap,
      alphaTest: 0.42,
    });
    this.disposables.push(canopyDepthMat);

    // 每棵树生成 16 个错落叶簇 + 门前花坛/校训石灌木丛
    const clustersPerTree = 16;
    const shrubClusters: Array<{ x: number; y: number; z: number; s: number; c: THREE.Color }> = [];

    // 正大门两侧花坛灌木（替代以前的绿色矩形方块）
    for (const side of [-1, 1]) {
      const base = pxToWorldXZ(389, 405);
      const fx = base.x + side * 12.2;
      const fz = base.z + 4.6;
      for (let k = -2; k <= 2; k++) {
        shrubClusters.push({
          x: fx + k * 1.25 + (rand() - 0.5) * 0.3,
          y: 0.92 + rand() * 0.2,
          z: fz + (rand() - 0.5) * 0.55,
          s: 0.48 + rand() * 0.16,
          c: new THREE.Color().setHSL(0.28 + rand() * 0.05, 0.42, 0.38 + rand() * 0.12),
        });
      }
    }
    // 校训石底座两侧装饰灌木
    const mottoPos = pxToWorldXZ(368, 376);
    for (let k = 0; k < 8; k++) {
      const side = k < 4 ? -1 : 1;
      shrubClusters.push({
        x: mottoPos.x + side * (2.6 + (k % 4) * 0.45),
        y: 0.85 + rand() * 0.22,
        z: mottoPos.z + (rand() - 0.5) * 1.8,
        s: 0.42 + rand() * 0.14,
        c: new THREE.Color().setHSL(0.27 + rand() * 0.05, 0.44, 0.36 + rand() * 0.12),
      });
    }

    const totalCanopyCount = placements.length * clustersPerTree + shrubClusters.length;
    this.canopyMesh = new THREE.InstancedMesh(clusterGeo, canopyMat, totalCanopyCount);
    this.canopyMesh.customDepthMaterial = canopyDepthMat;
    this.canopyMesh.castShadow = true;
    this.canopyMesh.receiveShadow = true;
    this.canopyMesh.name = 'no_collider_TreeCanopies';

    let cursor = 0;
    const tmpColor = new THREE.Color();

    // 分布模板：下层阴影暗绿 -> 中层饱满 -> 顶冠阳光浅绿
    const crownOffsets: Array<[number, number, number, number, number]> = [
      // [dx, dy, dz, scale, brightness]
      [0.0, 4.9, 0.0, 1.15, 1.14],
      [-0.95, 4.35, 0.55, 1.05, 1.06],
      [0.95, 4.4, 0.45, 1.02, 1.08],
      [0.2, 4.3, -1.0, 1.04, 1.04],
      [-0.75, 4.2, -0.75, 0.98, 1.0],
      [0.85, 4.15, -0.65, 1.0, 1.02],
      [-1.45, 3.6, 0.0, 0.96, 0.92],
      [1.45, 3.65, 0.15, 0.95, 0.94],
      [0.0, 3.6, 1.4, 0.98, 0.96],
      [-0.1, 3.55, -1.45, 0.94, 0.9],
      [-0.95, 3.3, 1.05, 0.92, 0.86],
      [1.0, 3.35, 0.95, 0.9, 0.88],
      [-0.95, 3.25, -1.0, 0.88, 0.82],
      [0.95, 3.2, -1.05, 0.88, 0.84],
      [0.0, 3.15, 0.0, 0.95, 0.78],
      [0.35, 5.15, 0.25, 0.85, 1.18],
    ];

    for (const p of placements) {
      const cosY = Math.cos(p.yaw);
      const sinY = Math.sin(p.yaw);
      const treeHueShift = (rand() - 0.5) * 0.05;

      for (let k = 0; k < crownOffsets.length; k++) {
        const [ox, oy, oz, cs, bright] = crownOffsets[k];
        const rx = (ox * cosY - oz * sinY) * p.scale;
        const rz = (ox * sinY + oz * cosY) * p.scale;

        dummy.position.set(p.x + rx, oy * p.scale, p.z + rz);
        dummy.rotation.set(
          (rand() - 0.5) * 0.5,
          rand() * Math.PI * 2,
          (rand() - 0.5) * 0.5
        );
        const s = cs * p.scale * (0.9 + rand() * 0.22);
        dummy.scale.set(s, s * (0.85 + rand() * 0.25), s);
        dummy.updateMatrix();

        this.canopyMesh.setMatrixAt(cursor, dummy.matrix);
        tmpColor.setHSL(0.28 + treeHueShift, 0.38, 0.44 * bright);
        this.canopyMesh.setColorAt(cursor, tmpColor);
        cursor++;
      }
    }

    for (const sh of shrubClusters) {
      dummy.position.set(sh.x, sh.y, sh.z);
      dummy.rotation.set((rand() - 0.5) * 0.3, rand() * Math.PI * 2, (rand() - 0.5) * 0.3);
      dummy.scale.set(sh.s, sh.s * 0.85, sh.s);
      dummy.updateMatrix();
      this.canopyMesh.setMatrixAt(cursor, dummy.matrix);
      this.canopyMesh.setColorAt(cursor, sh.c);
      cursor++;
    }

    this.canopyMesh.instanceMatrix.needsUpdate = true;
    if (this.canopyMesh.instanceColor) {
      this.canopyMesh.instanceColor.needsUpdate = true;
    }
    this.root.add(this.canopyMesh);
  }

  /**
   * 在南大门草坪、花园林荫地与科技楼草坪撒播 1,600 簇随风摇曳的 3D 野草丛
   */
  private buildGrassTufts(): void {
    const rand = seededRand(88421);

    const g1 = new THREE.PlaneGeometry(0.65, 0.48);
    g1.translate(0, 0.22, 0);
    const g2 = new THREE.PlaneGeometry(0.65, 0.48);
    g2.translate(0, 0.22, 0);
    g2.rotateY(Math.PI / 3);
    const g3 = new THREE.PlaneGeometry(0.65, 0.48);
    g3.translate(0, 0.22, 0);
    g3.rotateY(-Math.PI / 3);

    const tuftGeo = mergeGeometries([g1, g2, g3], false);
    g1.dispose();
    g2.dispose();
    g3.dispose();
    this.disposables.push(tuftGeo);

    const tuftMat = new THREE.MeshStandardMaterial({
      map: this.pbr.grassTuftMap,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.0,
    });

    tuftMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec4 gInst = vec4(0.0, 0.0, 0.0, 1.0);
           #ifdef USE_INSTANCING
             gInst = instanceMatrix * gInst;
           #endif
           float tipMask = smoothstep(0.05, 0.45, position.y);
           float gust = sin(uTime * 2.2 + gInst.x * 0.4 + gInst.z * 0.3) * 0.09;
           transformed.x += gust * tipMask;
           transformed.z += cos(uTime * 1.7 + gInst.z * 0.35) * 0.05 * tipMask;`
        );
    };
    tuftMat.customProgramCacheKey = () => 'campus-grass-wind';
    this.disposables.push(tuftMat);

    // 撒播区域（避开道路与硬质铺装广场）
    const lawnZones: Array<{ x1: number; y1: number; x2: number; y2: number; count: number }> = [
      // 进门后左侧南花园草地
      { x1: 180, y1: 265, x2: 372, y2: 396, count: 900 },
      // 中轴教学楼之间绿化带
      { x1: 405, y1: 245, x2: 505, y2: 294, count: 220 },
      // 科技楼前花园草坪
      { x1: 180, y1: 122, x2: 370, y2: 182, count: 280 },
      // 门外南侧草坡
      { x1: 20, y1: 408, x2: 350, y2: 416, count: 160 },
      { x1: 422, y1: 408, x2: 750, y2: 416, count: 160 },
    ];

    const coords: Array<{ x: number; z: number; s: number; yaw: number; tint: THREE.Color }> = [];
    for (const zone of lawnZones) {
      for (let i = 0; i < zone.count; i++) {
        const px = zone.x1 + rand() * (zone.x2 - zone.x1);
        const py = zone.y1 + rand() * (zone.y2 - zone.y1);
        // 避开小广场、凉亭与步道
        if (px >= 240 && px <= 306 && py >= 266 && py <= 306) continue;
        if (px >= 266 && px <= 284 && py >= 294) continue;
        if (py >= 278 && py <= 296 && px >= 298) continue;
        if (px >= 360 && px <= 416 && py >= 342) continue;
        if (px >= 270 && px <= 344 && py >= 120 && py <= 180) continue;
        if (px >= 198 && px <= 252 && py >= 126 && py <= 164) continue;

        const { x, z } = pxToWorldXZ(px, py);
        if (this.interactiveLawn.covers(x, z)) continue;
        coords.push({
          x,
          z,
          s: 0.72 + rand() * 0.68,
          yaw: rand() * Math.PI * 2,
          tint: new THREE.Color().setHSL(0.26 + rand() * 0.06, 0.35 + rand() * 0.12, 0.42 + rand() * 0.16),
        });
      }
    }

    this.grassMesh = new THREE.InstancedMesh(tuftGeo, tuftMat, coords.length);
    this.grassMesh.castShadow = false;
    this.grassMesh.receiveShadow = true;
    this.grassMesh.name = 'no_collider_LawnGrass';

    const dummy = new THREE.Object3D();
    coords.forEach((c, idx) => {
      dummy.position.set(c.x, 0.0, c.z);
      dummy.rotation.set(0, c.yaw, 0);
      dummy.scale.set(c.s, c.s, c.s);
      dummy.updateMatrix();
      this.grassMesh.setMatrixAt(idx, dummy.matrix);
      this.grassMesh.setColorAt(idx, c.tint);
    });
    this.grassMesh.instanceMatrix.needsUpdate = true;
    if (this.grassMesh.instanceColor) {
      this.grassMesh.instanceColor.needsUpdate = true;
    }
    this.root.add(this.grassMesh);
  }

  /**
   * 在迎宾国旗台顶部挂载真实随风飘扬的 3D 布料校旗
   */
  private buildAnimatedFlag(): void {
    const flagGeo = new THREE.PlaneGeometry(2.6, 1.7, 22, 10);
    // 左边缘贴紧旗杆 (x = 0)
    flagGeo.translate(1.3, 0, 0);
    this.disposables.push(flagGeo);

    const flagMat = new THREE.MeshStandardMaterial({
      map: this.pbr.flagMap,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.02,
    });

    flagMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uTime;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float distNorm = clamp(position.x / 2.6, 0.0, 1.0);
           float wave1 = sin(distNorm * 5.5 - uTime * 4.4 + position.y * 1.4);
           float wave2 = cos(distNorm * 9.0 - uTime * 6.8) * 0.35;
           transformed.z += (wave1 + wave2) * 0.22 * pow(distNorm, 1.15);
           transformed.y += sin(distNorm * 4.0 - uTime * 3.2) * 0.05 * distNorm;`
        );
    };
    flagMat.customProgramCacheKey = () => 'campus-flag-wave';
    this.disposables.push(flagMat);

    const fp = pxToWorldXZ(371.0, 348.0);
    this.flagMesh = new THREE.Mesh(flagGeo, flagMat);
    this.flagMesh.position.set(fp.x, 12.95, fp.z);
    this.flagMesh.rotation.y = Math.PI * 0.14;
    this.flagMesh.castShadow = true;
    this.flagMesh.name = 'no_collider_AnimatedFlag';
    this.root.add(this.flagMesh);
  }

  public setMode(mode: GameMode): void {
    // 黑夜模式关闭高开销镂空树冠阴影投射（树干仍投射阴影），大幅提升黑夜手电筒帧率
    this.canopyMesh.castShadow = mode === 'day';
  }

  /** 更新风和踩踏状态，并返回本帧是否准备了一块草坪。 */
  public update(delta: number, playerPosition: THREE.Vector3): boolean {
    const dt = Math.min(delta, 0.05);
    this.windUniforms.uTime.value += dt;
    return this.interactiveLawn.update(playerPosition, this.windUniforms.uTime.value);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}

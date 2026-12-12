import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { GameMode } from '../types';
import { buildCamphor } from './CamphorTree';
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
 * - 多叉分枝树干（法线贴图树皮）+ 弯曲叶簇树冠（GPU 风吹微动 + 斑驳树影）
 * - 花园与绿地 3D 摇曳草丛（InstancedMesh 高性能渲染）
 * - 正大门与校训石旁的有机灌木花丛
 * - 旗杆顶部随风飘扬的 3D 布料校旗（行波顶点着色器）
 */
export class VegetationSystem {
  private readonly root = new THREE.Group();
  private readonly pbr: ProceduralPBR;

  private readonly canopies: THREE.InstancedMesh[] = [];
  private grassMesh!: THREE.InstancedMesh;
  private flagMesh!: THREE.Mesh;
  private readonly interactiveLawn: InteractiveLawn;

  private readonly windUniforms = {
    uTime: { value: 0 },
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
    this.buildLeafLitter();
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
        if (x >= 252 && x <= 302 && y >= 292) continue;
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
      if (y < 235) addTreePx(376, y, 0.95 + rand() * 0.15);
      addTreePx(510, y, 0.95 + rand() * 0.15);
    }

    // 入口两侧留出门匾视线，园道内侧的树与行人路径错开。
    const tree = (x: number, z: number, scale: number) => {
      placements.push({ x, z, scale, yaw: rand() * 2 * Math.PI });
    };
    for (const side of [-1, 1]) {
      tree(-40.7 + side * 16.1, 93, 1.37);
      tree(-40.7 + side * 18.3, 99, 1.13);
      for (let i = 0; i < 5; i++) {
        tree(-101.75 + side * (7.7 + rand()), 44.4 + i * 9.4 + rand(), .89 + rand() * .41);
      }
      for (let i = 0; i < 4; i++) {
        tree(-82 + i * 9.7, 31.1 + side * (6.1 + rand() * .52), .94 + rand() * .24);
      }
    }
    for (const z of [17.6, 36.8, 45.9, 55.3, 61]) tree(-48.65, z, 1.03 + rand() * .27);
    for (const z of [18.6, 28.5, 60.5]) tree(-34.06, z, .85 + rand() * .19);
    for (const x of [-146, -134, -121, -83, -69, -56]) tree(x, 17.85, 1 + rand() * .25);
    tree(-65.8, -44.1, 1.06);
    tree(-107.1, -38.8, 1.15);
    for (let x = -66; x < -18; x += 6) tree(x, -108 + rand() * 4, 1.23 + rand() * .51);

    const trunkMat = new THREE.MeshStandardMaterial({
      color: 0x90887d, map: this.pbr.bark.map,
      normalMap: this.pbr.bark.normalMap, normalScale: new THREE.Vector2(.86, .86),
      roughnessMap: this.pbr.bark.roughnessMap, roughness: .96,
    });
    // 提升主枝与根部的层次，根颈的阴影过渡跟随树干自身的高度和缩放。
    trunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vRoot;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vRoot = mix(0.34, 1.0, smoothstep(0.0, 0.83, position.y));`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vRoot;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vRoot;');
    };
    const canopyMat = new THREE.MeshStandardMaterial({
      map: this.pbr.leafClusterMap, alphaTest: .29, side: THREE.DoubleSide, roughness: .94,
    });
    canopyMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.windUniforms.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vec3 world = (instanceMatrix * vec4(position, 1.0)).xyz;
          float phase = dot(world.xz, vec2(0.39, 0.26)) + world.y * 0.83;
          float gust = sin(phase + 1.45 * uTime) * 0.056 + sin(phase * 2.5 + uTime * 3.6) * 0.017;
          transformed.x += gust * smoothstep(0.1, 6.0, position.y);
          transformed.z += 0.012 * cos(phase * 3.7 + uTime * 2.1) * uv.y;`);
      // 法线代表整簇的外轮廓，背面也应使用朝外法线，薄叶在背光下保留少量透光。
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal *= faceDirection;')
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
          reflectedLight.indirectDiffuse *= 1.22;
          reflectedLight.directSpecular *= 0.21;`);
    };
    const depth = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking, map: this.pbr.leafClusterMap, alphaTest: canopyMat.alphaTest,
    });
    this.disposables.push(trunkMat, canopyMat, depth);
    const dummy = new THREE.Object3D();

    const addInstances = (geo: THREE.BufferGeometry, count: number, name: string, woody = false) => {
      const mesh = new THREE.InstancedMesh(geo, woody ? trunkMat : canopyMat, count);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = 'no_collider_' + name;
      if (!woody) {
        mesh.customDepthMaterial = depth;
        this.canopies.push(mesh);
      }
      this.disposables.push(geo, mesh);
      this.root.add(mesh);
      return mesh;
    };

    for (const [variant, spread] of [.86, 1.04, 1.17].entries()) {
      const group = placements.filter((_, i) => i % 3 === variant);
      const { bark, foliage } = buildCamphor(rand, spread);
      const trunks = addInstances(bark, group.length, 'TreeTrunks', true);
      const crowns = addInstances(foliage, group.length, 'TreeCanopies');
      const color = new THREE.Color();
      group.forEach((p, i) => {
        dummy.position.set(p.x, 0, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.scale, p.scale * (.88 + rand() * .28), p.scale * (.87 + rand() * .22));
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);
        crowns.setMatrixAt(i, dummy.matrix);
        color.setRGB(.72 + rand() * .47, .79 + rand() * .27, .62 + rand() * .39);
        crowns.setColorAt(i, color);
      });
    }

    // 用低矮的灌木收住草坪边界，在路口、台阶、校训石前保留开口。
    const shrubs: Array<[number, number, number, number, number]> = [];
    const shrub = (x: number, y: number, z: number, size: number, tint = 0xb0bd84) => {
      shrubs.push([x, y, z, size, tint]);
    };
    const hedge = (x: number, z: number, dx: number, dz: number, y = 0) => {
      const count = Math.ceil(Math.hypot(dx, dz) / .42);
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        shrub(x + dx * t + rand() * .26, y, z + dz * t + rand() * .26, .73 + rand() * .49,
          i % 13 < 4 ? 0xc9af77 : 0xa4c086);
      }
    };
    for (const side of [-1, 1]) {
      hedge(-40.7 + side * 10.9, 100.3, side * 5, 0, .12);
      hedge(-40.7 + side * 11, 99.55, side * 5, 0, .12);
      hedge(-101.8 + side * 6.35, 41.3, 0, 24.1);
      hedge(-101.8 + side * 6.35, 68.9, 0, 18.4);
      hedge(-86.9, 31.05 + side * 4.64, 38.5, 0);
      hedge(-101.8 + side * 7.5, 16.1, side * 43, 0);
      hedge(-52.25 + side * 2.65, 82, 0, 2.58, .57);
    }
    hedge(-47.65, 36, 0, 25.3);
    hedge(-47.65, 16.4, 0, 9.3);
    hedge(-57.16, 72, 0, 15.8);
    hedge(-34.41, 36, 0, 25.3);
    for (let i = 0; i < 295; i++) {
      const angle = 2.4 * i;
      const r = Math.sqrt(i / 295) * 6.1;
      shrub(-86.9 + r * Math.sin(angle), .46, -45.375 + r * Math.cos(angle),
        1.75 - .135 * r + rand() * .25, r < 3.3 ? 0xf28d5c : r < 4.1 ? 0xffdf83 : 0x96ad78);
    }
    const sprays = Array.from({ length: 5 }, (_, k) => {
      const plane = new THREE.PlaneGeometry(1.48, 1.17, 2, 2);
      plane.rotateX(-.3 - k * .24);
      plane.translate(0, .44, .2);
      return plane.rotateY(2.4 * k);
    });
    const bushes = addInstances(mergeGeometries(sprays, false), shrubs.length, 'GardenShrubs');
    sprays.forEach((plane) => plane.dispose());
    const tint = new THREE.Color();
    shrubs.forEach(([x, y, z, s, rgb], i) => {
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(s, s * .94, s);
      dummy.updateMatrix();
      bushes.setMatrixAt(i, dummy.matrix);
      bushes.setColorAt(i, tint.setHex(rgb).multiplyScalar(1.8 + rand() * .8));
    });
  }

  /** 用折起的叶脊接住侧光，落叶以小簇分布在路缘。 */
  private buildLeafLitter(): void {
    const rand = seededRand(617);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -.067, 0, 0, -.018, .004, .028, .038, .001, .015, .073, .009, 0,
      .035, .004, -.016, -.021, .002, -.025, -.004, .012, 0,
    ], 3));
    geometry.setIndex([0, 1, 6, 1, 2, 6, 2, 3, 6, 3, 4, 6, 4, 5, 6, 5, 0, 6]);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ roughness: .89, side: THREE.DoubleSide });
    const palette = [0x896333, 0xb48842, 0x805031, 0xc3a14c, 0x756739, 0x94672f, 0x695332];
    const transform = new THREE.Object3D();
    const color = new THREE.Color();
    // 路段沿 X 或 Z 轴延伸。inward 指向路面，避免把落叶散到路缘石背后。
    const segments: Array<[x: number, y: number, z: number, dx: number, dz: number, inward: number]> = [];
    for (const sign of [-1, 1]) {
      segments.push(
        [-40.7 + sign * 5.76, .074, 36, 0, 25, -sign],
        [-40.7 + sign * 5.76, .074, 16, 0, 10, -sign],
        [-101.75 + sign * 5.16, .125, 41, 0, 45, -sign],
        [-86, .125, 31.08 + sign * 3.57, 38, 0, -sign],
        [-40.7 + sign * 11.8, .125, 101.42, sign * 3.7, 0, 1],
      );
    }
    const count = segments.reduce((n, [, , , dx, dz]) => n + Math.ceil(Math.hypot(dx, dz) * 5), 0);
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.name = 'no_collider_FallenLeaves';
    mesh.receiveShadow = true;
    let index = 0;
    for (const [x, y, z, dx, dz, inward] of segments) {
      const n = Math.ceil(Math.hypot(dx, dz) * 5);
      let t = rand();
      for (let j = 0; j < n; j++) {
        if (rand() < .28) t = rand();
        const f = THREE.MathUtils.clamp(t + (rand() - .5) * .055, 0, 1);
        const drift = Math.pow(rand(), 3) * 1.45 * inward;
        const px = x + dx * f + (dx ? 0 : drift);
        const pz = z + dz * f + (dz ? 0 : drift);
        transform.position.set(px, y + rand() * .003, pz);
        transform.rotation.y = rand() * Math.PI * 2;
        transform.scale.setScalar(.49 + rand() * .72);
        transform.updateMatrix();
        mesh.setMatrixAt(index, transform.matrix);
        mesh.setColorAt(index++, color.setHex(palette[Math.floor(rand() * palette.length)]));
      }
    }
    this.disposables.push(mesh, geometry, material);
    this.root.add(mesh);
  }

  /** 在没有交互式草坪的区域撒播随风摇曳的野草。 */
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
        if (px >= 400 && px <= 510 && py <= 272) continue;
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
    for (const canopy of this.canopies) canopy.castShadow = mode === 'day';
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

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { CAMPUS_CONFIG } from '../config';
import type { CampusBuildResult, ColliderBox } from '../types';

const NON_COLLIDER_KEYWORDS = [
  'ground',
  'floor',
  'terrain',
  'road',
  'grass',
  'track',
  'sky',
  'no_collider',
];

/**
 * 负责构建占位校园场景，并预留 GLTFLoader + DRACOLoader 外部 .glb 模型加载与碰撞体提取能力
 */
export class CampusBuilder {
  private readonly gltfLoader: GLTFLoader;
  private readonly dracoLoader: DRACOLoader;

  constructor() {
    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath(CAMPUS_CONFIG.DRACO_DECODER_PATH);

    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);
  }

  public async buildCampus(scene: THREE.Scene): Promise<CampusBuildResult> {
    if (CAMPUS_CONFIG.USE_CUSTOM_CAMPUS_MODEL) {
      try {
        const result = await this.loadCustomCampusModel(CAMPUS_CONFIG.CUSTOM_MODEL_PATH);
        scene.add(result.campusGroup);
        return result;
      } catch (err) {
        console.warn(
          `[CampusBuilder] 加载自定义模型 "${CAMPUS_CONFIG.CUSTOM_MODEL_PATH}" 失败，已自动回退到占位校园场景。`,
          err
        );
        const fallback = this.buildPlaceholderCampus();
        fallback.warning = `未找到 ${CAMPUS_CONFIG.CUSTOM_MODEL_PATH}，已自动回退到占位校园场景`;
        scene.add(fallback.campusGroup);
        return fallback;
      }
    }

    const placeholder = this.buildPlaceholderCampus();
    scene.add(placeholder.campusGroup);
    return placeholder;
  }

  /**
   * 加载外部 Blender 导出的 campus.glb 模型并自动提取建筑碰撞盒
   */
  private async loadCustomCampusModel(url: string): Promise<CampusBuildResult> {
    const gltf = await this.gltfLoader.loadAsync(url);
    const campusGroup = new THREE.Group();
    campusGroup.name = 'CustomCampusRoot';
    campusGroup.add(gltf.scene);
    campusGroup.updateMatrixWorld(true);

    const colliders: ColliderBox[] = [];
    const environmentMeshes: THREE.Object3D[] = [];

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      const lowerName = obj.name.toLowerCase();
      const isDedicatedCollider = lowerName.startsWith('collider_');

      if (isDedicatedCollider) {
        obj.visible = false;
      } else {
        obj.castShadow = true;
        obj.receiveShadow = true;
        environmentMeshes.push(obj);
      }

      const skipCollider = NON_COLLIDER_KEYWORDS.some((kw) => lowerName.includes(kw));
      if (!skipCollider) {
        const box = new THREE.Box3().setFromObject(obj);
        if (!box.isEmpty()) {
          const size = new THREE.Vector3();
          box.getSize(size);
          // 忽略极薄的地面装饰贴片，只为具有明显高度的物体生成碰撞
          if (size.y > 0.35 || isDedicatedCollider) {
            colliders.push({
              id: obj.name || `custom-mesh-${colliders.length}`,
              box,
            });
          }
        }
      }
    });

    // 确保外部模型也拥有外围世界边界墙碰撞，防止玩家掉出地图
    this.addBoundaryCollidersOnly(colliders);

    return {
      campusGroup,
      colliders,
      environmentMeshes,
      usedCustomModel: true,
    };
  }

  /**
   * 构建第一阶段基础几何体占位校园：
   * - 100m × 100m 地面与主干道
   * - 2 栋教学楼（主教学楼 + 第二教学楼）
   * - 1 个操场区域（跑道 + 绿茵场 + 看台）
   * - 四周校园围墙
   */
  private buildPlaceholderCampus(): CampusBuildResult {
    const campusGroup = new THREE.Group();
    campusGroup.name = 'PlaceholderCampus';

    const colliders: ColliderBox[] = [];
    const environmentMeshes: THREE.Object3D[] = [];

    const registerStaticBox = (
      id: string,
      mesh: THREE.Mesh,
      addCollider = true
    ): void => {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      campusGroup.add(mesh);
      environmentMeshes.push(mesh);

      if (addCollider) {
        mesh.updateMatrixWorld(true);
        colliders.push({
          id,
          box: new THREE.Box3().setFromObject(mesh),
        });
      }
    };

    // 1. 100m x 100m 校园地面
    const groundTexture = this.createGroundTexture();
    const groundMat = new THREE.MeshStandardMaterial({
      map: groundTexture,
      roughness: 0.92,
      metalness: 0.02,
    });
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(CAMPUS_CONFIG.WORLD_SIZE, CAMPUS_CONFIG.WORLD_SIZE),
      groundMat
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    ground.name = 'campus_ground';
    campusGroup.add(ground);
    environmentMeshes.push(ground);

    // 校园主干道与中心广场（无碰撞装饰层）
    const roadMat = new THREE.MeshStandardMaterial({
      color: 0x5c646d,
      roughness: 0.88,
    });
    const northSouthRoad = new THREE.Mesh(new THREE.BoxGeometry(8, 0.04, 68), roadMat);
    northSouthRoad.position.set(0, 0.02, 10);
    northSouthRoad.receiveShadow = true;
    campusGroup.add(northSouthRoad);

    const eastWestRoad = new THREE.Mesh(new THREE.BoxGeometry(58, 0.04, 6), roadMat);
    eastWestRoad.position.set(-2, 0.02, 8);
    eastWestRoad.receiveShadow = true;
    campusGroup.add(eastWestRoad);

    const plazaMat = new THREE.MeshStandardMaterial({
      color: 0x8e969e,
      roughness: 0.85,
    });
    const centralPlaza = new THREE.Mesh(new THREE.CylinderGeometry(7.5, 7.5, 0.05, 32), plazaMat);
    centralPlaza.position.set(0, 0.025, 8);
    centralPlaza.receiveShadow = true;
    campusGroup.add(centralPlaza);

    // 2. 教学楼 A：主教学楼（北侧）
    const mainFacadeTex = this.createBuildingWindowTexture('#d9dde2', '#3a5572', 8, 3);
    const mainBuildingMat = new THREE.MeshStandardMaterial({
      map: mainFacadeTex,
      roughness: 0.78,
    });
    const mainBuilding = new THREE.Mesh(new THREE.BoxGeometry(32, 12, 12), mainBuildingMat);
    mainBuilding.position.set(0, 6, -26);
    mainBuilding.name = 'main_teaching_building';
    registerStaticBox('main-teaching-building', mainBuilding, true);

    // 主教学楼屋顶女儿墙 & 入口门厅
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x8f3d38, roughness: 0.7 });
    const mainRoofTrim = new THREE.Mesh(new THREE.BoxGeometry(32.8, 0.7, 12.8), trimMat);
    mainRoofTrim.position.set(0, 12.35, -26);
    registerStaticBox('main-roof-trim', mainRoofTrim, false);

    const mainPorch = new THREE.Mesh(
      new THREE.BoxGeometry(8, 0.6, 3.2),
      new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.75 })
    );
    mainPorch.position.set(0, 4.2, -18.6);
    registerStaticBox('main-porch', mainPorch, false);

    // 3. 教学楼 B：第二教学楼 / 实验楼（西侧）
    const secondFacadeTex = this.createBuildingWindowTexture('#dfd4c3', '#354f63', 6, 3);
    const secondBuildingMat = new THREE.MeshStandardMaterial({
      map: secondFacadeTex,
      roughness: 0.8,
    });
    const secondBuilding = new THREE.Mesh(new THREE.BoxGeometry(14, 10, 26), secondBuildingMat);
    secondBuilding.position.set(-28, 5, 8);
    secondBuilding.name = 'second_teaching_building';
    registerStaticBox('second-teaching-building', secondBuilding, true);

    const secondRoofTrim = new THREE.Mesh(new THREE.BoxGeometry(14.8, 0.6, 26.8), trimMat);
    secondRoofTrim.position.set(-28, 10.3, 8);
    registerStaticBox('second-roof-trim', secondRoofTrim, false);

    // 4. 操场区域（东侧）：塑胶跑道 + 绿茵场 + 看台
    const trackMat = new THREE.MeshStandardMaterial({ color: 0xb64b3a, roughness: 0.9 });
    const trackMesh = new THREE.Mesh(new THREE.BoxGeometry(24, 0.05, 38), trackMat);
    trackMesh.position.set(22, 0.025, 14);
    trackMesh.receiveShadow = true;
    campusGroup.add(trackMesh);

    const turfMat = new THREE.MeshStandardMaterial({ color: 0x3f8f48, roughness: 0.92 });
    const turfMesh = new THREE.Mesh(new THREE.BoxGeometry(15, 0.07, 29), turfMat);
    turfMesh.position.set(22, 0.035, 14);
    turfMesh.receiveShadow = true;
    campusGroup.add(turfMesh);

    // 操场看台（带碰撞，防止穿墙）
    const standMat = new THREE.MeshStandardMaterial({ color: 0xb5bcc4, roughness: 0.8 });
    const bleachers = new THREE.Mesh(new THREE.BoxGeometry(5.5, 4.0, 22), standMat);
    bleachers.position.set(38.5, 2.0, 14);
    bleachers.name = 'playground_stands';
    registerStaticBox('playground-stands', bleachers, true);

    const standCanopy = new THREE.Mesh(
      new THREE.BoxGeometry(6.5, 0.35, 22.8),
      new THREE.MeshStandardMaterial({ color: 0x2c4a6b, roughness: 0.6 })
    );
    standCanopy.position.set(38.2, 6.2, 14);
    registerStaticBox('playground-canopy', standCanopy, false);

    // 5. 校园围墙（包围 100m x 100m 四周，全部带碰撞）
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ab, roughness: 0.88 });
    const wallHeight = 3.8;
    const wallThickness = 1.0;
    const half = CAMPUS_CONFIG.HALF_WORLD;

    const wallSpecs: Array<{ id: string; w: number; h: number; d: number; x: number; z: number }> = [
      { id: 'wall-north', w: CAMPUS_CONFIG.WORLD_SIZE + 1, h: wallHeight, d: wallThickness, x: 0, z: -half },
      { id: 'wall-south', w: CAMPUS_CONFIG.WORLD_SIZE + 1, h: wallHeight, d: wallThickness, x: 0, z: half },
      { id: 'wall-west', w: wallThickness, h: wallHeight, d: CAMPUS_CONFIG.WORLD_SIZE + 1, x: -half, z: 0 },
      { id: 'wall-east', w: wallThickness, h: wallHeight, d: CAMPUS_CONFIG.WORLD_SIZE + 1, x: half, z: 0 },
    ];

    for (const w of wallSpecs) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w.w, w.h, w.d), wallMat);
      wall.position.set(w.x, w.h / 2, w.z);
      registerStaticBox(w.id, wall, true);
    }

    // 6. 少量简易行道树（增加空间参照感与夜晚手电筒光影层次）
    const treePositions = [
      { x: -11, z: -12 },
      { x: 11, z: -12 },
      { x: -11, z: 22 },
      { x: 11, z: 22 },
      { x: -11, z: 34 },
      { x: 11, z: 34 },
    ];
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4c35, roughness: 0.9 });
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x3b6e3c, roughness: 0.85 });

    treePositions.forEach((pos, idx) => {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 2.8, 8), trunkMat);
      trunk.position.set(pos.x, 1.4, pos.z);
      registerStaticBox(`tree-trunk-${idx}`, trunk, true);

      const crown = new THREE.Mesh(new THREE.ConeGeometry(1.9, 3.6, 8), crownMat);
      crown.position.set(pos.x, 4.2, pos.z);
      registerStaticBox(`tree-crown-${idx}`, crown, false);
    });

    return {
      campusGroup,
      colliders,
      environmentMeshes,
      usedCustomModel: false,
    };
  }

  private addBoundaryCollidersOnly(colliders: ColliderBox[]): void {
    const half = CAMPUS_CONFIG.HALF_WORLD;
    const h = 10;
    const t = 1;
    colliders.push(
      { id: 'bound-north', box: new THREE.Box3(new THREE.Vector3(-half, 0, -half - t), new THREE.Vector3(half, h, -half)) },
      { id: 'bound-south', box: new THREE.Box3(new THREE.Vector3(-half, 0, half), new THREE.Vector3(half, h, half + t)) },
      { id: 'bound-west', box: new THREE.Box3(new THREE.Vector3(-half - t, 0, -half), new THREE.Vector3(-half, h, half)) },
      { id: 'bound-east', box: new THREE.Box3(new THREE.Vector3(half, 0, -half), new THREE.Vector3(half + t, h, half)) }
    );
  }

  /**
   * 程序化生成草地/校园方格地面纹理，避免纯色地面导致漫游缺少距离感
   */
  private createGroundTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#5e8453';
      ctx.fillRect(0, 0, 512, 512);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 2;
      const step = 64;
      for (let i = 0; i <= 512; i += step) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, 512);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(0, i);
        ctx.lineTo(512, i);
        ctx.stroke();
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(16, 16);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  /**
   * 程序化生成简易教学楼窗户贴图
   */
  private createBuildingWindowTexture(
    wallColor: string,
    windowColor: string,
    cols: number,
    rows: number
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = wallColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const padX = canvas.width / cols;
      const padY = canvas.height / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = c * padX + padX * 0.22;
          const y = r * padY + padY * 0.24;
          const w = padX * 0.56;
          const h = padY * 0.52;

          ctx.fillStyle = windowColor;
          ctx.fillRect(x, y, w, h);

          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 2;
          ctx.strokeRect(x, y, w, h);
        }
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  public dispose(): void {
    this.dracoLoader.dispose();
  }
}

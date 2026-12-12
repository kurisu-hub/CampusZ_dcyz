import * as THREE from 'three';
import { PLAYER_CONFIG } from '../config';

const TILE_SIZE = 8;
const TUFT_SPACING = 0.26;
const GRASS_REACH = 25;
const STEP_COUNT = 8;

interface GroundFace {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  x: number;
  z: number;
  y: number;
  uX: number;
  uY: number;
  uZ: number;
  vX: number;
  vY: number;
  vZ: number;
  inverseArea: number;
  isLawn: boolean;
}

interface LawnTile {
  x: number;
  z: number;
  width: number;
  depth: number;
  groundFaces: GroundFace[];
  mesh?: THREE.InstancedMesh;
  ready: boolean;
}

function randomFor(seed: number): () => number {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** 为每簇草生成有弧度和中脊的叶片，顶点属性记录从固定根部到叶尖的比例。 */
function buildTuftGeometry(): THREE.BufferGeometry {
  const random = randomFor(9781);
  const positions: number[] = [];
  const colors: number[] = [];
  const bladeHeights: number[] = [];
  const indices: number[] = [];
  const rootColor = new THREE.Color(0x36532e);
  const midColor = new THREE.Color(0x638c44);
  const tipColor = new THREE.Color(0x83a655);
  const color = new THREE.Color();
  for (let blade = 0; blade < 8; blade++) {
    const short = blade >= 5;
    const profile = short ? [0, 0.55] : [0, 0.34, 0.69];
    const angle = blade * 2.39996 + random() * 0.6;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const rootOffset = 0.025 + random() * (short ? 0.145 : 0.105);
    const height = short ? 0.066 + random() * 0.055 : 0.109 + random() * 0.12;
    const width = short ? 0.024 + random() * 0.015 : 0.016 + random() * 0.014;
    const curve = 0.045 + random() * (short ? 0.044 : 0.08);
    const first = positions.length / 3;

    profile.forEach((t, row) => {
      const offset = rootOffset + curve * t * t;
      const halfWidth = width * [0.76, 1, 0.58][row] * 0.5;
      color.copy(rootColor).lerp(midColor, Math.min(1, t * 1.6));
      for (const side of [-1, 0, 1]) {
        const fold = side === 0 ? halfWidth * 0.42 : 0;
        positions.push(dx * (offset + fold) - dz * halfWidth * side, height * t,
          dz * (offset + fold) + dx * halfWidth * side);
        colors.push(color.r, color.g, color.b);
        bladeHeights.push(t);
      }
      if (row > 0) {
        const lower = first + (row - 1) * 3;
        indices.push(lower, lower + 3, lower + 4, lower, lower + 4, lower + 1,
          lower + 1, lower + 4, lower + 5, lower + 1, lower + 5, lower + 2);
      }
    });
    positions.push(dx * (rootOffset + curve), height, dz * (rootOffset + curve));
    colors.push(tipColor.r, tipColor.g, tipColor.b);
    bladeHeights.push(1);
    const tip = first + profile.length * 3;
    indices.push(tip - 3, tip, tip - 2, tip - 2, tip, tip - 1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aBladeHeight', new THREE.Float32BufferAttribute(bladeHeights, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** 教学楼前地面近处使用实例草叶，并在显卡上计算风和脚步造成的弯曲。 */
export class InteractiveLawn {
  private readonly root = new THREE.Group();
  private readonly geometry = buildTuftGeometry();
  private readonly material: THREE.MeshStandardMaterial;
  private readonly tiles: LawnTile[] = [];
  private shaderProbe?: THREE.InstancedMesh;
  private readonly walker = { value: new THREE.Vector3() };
  private readonly footsteps = {
    value: Array.from({ length: STEP_COUNT }, () => new THREE.Vector3(0, 0, -10)),
  };
  private readonly previousStep = new THREE.Vector2(Infinity, Infinity);
  private nextStep = 0;

  constructor(
    parent: THREE.Object3D,
    private readonly boundary: THREE.Box2,
    environment: readonly THREE.Object3D[],
    time: { value: number }
  ) {
    this.root.name = 'no_collider_InteractiveLawn';
    this.material = this.buildMaterial(time);
    this.createTiles(environment);
    if (this.tiles.length > 0) {
      // 在启动预热时编译同样带实例颜色的草叶着色器，实际草坪仍在靠近时才生成。
      this.shaderProbe = new THREE.InstancedMesh(this.geometry, this.material, 1);
      this.shaderProbe.setColorAt(0, new THREE.Color(0xffffff));
      this.shaderProbe.receiveShadow = true;
      this.shaderProbe.visible = false;
      this.root.add(this.shaderProbe);
    }
    parent.add(this.root);
  }

  private releaseShaderProbe(): void {
    if (!this.shaderProbe) return;
    this.shaderProbe.removeFromParent();
    this.shaderProbe.dispose();
    this.shaderProbe = undefined;
  }

  public covers(x: number, z: number): boolean {
    return this.tiles.length > 0 && x >= this.boundary.min.x && x <= this.boundary.max.x
      && z >= this.boundary.min.y && z <= this.boundary.max.y;
  }

  private buildMaterial(time: { value: number }): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.97,
      envMapIntensity: 0.35,
    });
    material.onBeforeCompile = (shader) => {
      // 双面草叶的背面也能透过天空光，向上混合法线避免近处出现成片黑色叶尖。
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `
        #include <normal_fragment_begin>
        normal = normalize(normal * 0.56 + mat3(viewMatrix) * vec3(0.0, 0.83, 0.0));`);
      shader.uniforms.uGrassTime = time;
      shader.uniforms.uGrassWalker = this.walker;
      shader.uniforms.uGrassSteps = this.footsteps;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uGrassTime;
           uniform vec3 uGrassWalker;
           uniform vec3 uGrassSteps[${STEP_COUNT}];
           attribute float aBladeHeight;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec2 root = instanceMatrix[3].xz;
           vec2 fromWalker = root - uGrassWalker.xy;
           float walkerDistance = length(fromWalker);
           float fade = 1.0 - smoothstep(14.0, ${GRASS_REACH.toFixed(1)}, walkerDistance);

           float gust = sin(uGrassTime * 2.1 + dot(root, vec2(0.65, 0.42)));
           float flutter = sin(uGrassTime * 4.0 + dot(root, vec2(-1.7, 1.1)) + position.y * 9.0);
           vec2 bend = vec2(0.021 + gust * 0.032, gust * 0.012 + flutter * 0.012);
           float pressure = (1.0 - smoothstep(0.25, 1.06, walkerDistance)) * uGrassWalker.z;
           vec2 away = fromWalker / max(walkerDistance, 0.065);

           if (walkerDistance < 10.0) {
             for (int i = 0; i < ${STEP_COUNT}; i++) {
               vec3 step = uGrassSteps[i];
               float recovery = 1.0 - smoothstep(0.07, 1.15, uGrassTime - step.z);
               vec2 fromStep = root - step.xy;
               float stepDistance = length(fromStep);
               float stepPressure = (1.0 - smoothstep(0.2, 0.78, stepDistance)) * recovery * 0.90;
               if (stepPressure > pressure) {
                 pressure = stepPressure;
                 away = fromStep / max(stepDistance, 0.065);
               }
             }
           }

           bend += away * 0.195 * pressure;
           float tip = aBladeHeight * aBladeHeight;
           vec2 axisX = instanceMatrix[0].xz;
           vec2 axisZ = instanceMatrix[2].xz;
           transformed.x += dot(bend, axisX) / dot(axisX, axisX) * tip;
           transformed.z += dot(bend, axisZ) / dot(axisZ, axisZ) * tip;
           transformed.y *= 1.0 - pressure * 0.85 * aBladeHeight;
           transformed *= fade;`
        );
    };
    material.customProgramCacheKey = () => 'campus-interactive-lawn';
    return material;
  }

  /** 启动时把地表三角形投影到 XZ 平面，分配给其实际覆盖的瓦片。 */
  private createTiles(environment: readonly THREE.Object3D[]): void {
    const { min, max } = this.boundary;
    const columns = Math.ceil((max.x - min.x) / TILE_SIZE);
    const rows = Math.ceil((max.y - min.y) / TILE_SIZE);
    const grid: LawnTile[] = [];
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < rows; row++) {
        const x = min.x + TILE_SIZE * column;
        const z = min.y + TILE_SIZE * row;
        grid.push({ x, z, width: Math.min(TILE_SIZE, max.x - x), depth: Math.min(TILE_SIZE, max.y - z),
          groundFaces: [], ready: false });
      }
    }

    const bounds = new THREE.Box3();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (const object of environment) {
      if (!(object instanceof THREE.Mesh) || !object.visible) continue;
      object.updateWorldMatrix(true, false);
      bounds.setFromObject(object);
      if (bounds.min.y > 1.2 || bounds.isEmpty()
        || bounds.min.x > max.x || bounds.max.x < min.x
        || bounds.min.z > max.y || bounds.max.z < min.y) continue;

      const name = object.name.toLowerCase();
      const isLawn = name === 'ground_campus_base' || name === 'campus_ground';
      const geometry = object.geometry;
      const position = geometry.getAttribute('position');
      const indices = geometry.getIndex();
      if (!position) continue;

      for (let i = 0, count = indices?.count ?? position.count; i + 2 < count; i += 3) {
        a.fromBufferAttribute(position, indices ? indices.getX(i) : i).applyMatrix4(object.matrixWorld);
        b.fromBufferAttribute(position, indices ? indices.getX(i + 1) : i + 1).applyMatrix4(object.matrixWorld);
        c.fromBufferAttribute(position, indices ? indices.getX(i + 2) : i + 2).applyMatrix4(object.matrixWorld);
        const minX = Math.min(a.x, b.x, c.x);
        const maxX = Math.max(a.x, b.x, c.x);
        const minZ = Math.min(a.z, b.z, c.z);
        const maxZ = Math.max(a.z, b.z, c.z);
        if (minX > max.x || maxX < min.x || minZ > max.y || maxZ < min.y) continue;

        const uX = b.x - a.x;
        const uZ = b.z - a.z;
        const vX = c.x - a.x;
        const vZ = c.z - a.z;
        const area = uX * vZ - uZ * vX;
        if (Math.abs(area) < 1e-8) continue;
        const face: GroundFace = {
          minX, maxX, minZ, maxZ, x: a.x, y: a.y, z: a.z,
          uX, uY: b.y - a.y, uZ, vX, vY: c.y - a.y, vZ, inverseArea: 1 / area, isLawn,
        };
        const firstColumn = Math.max(0, Math.floor((minX - min.x) / TILE_SIZE));
        const endColumn = Math.min(columns - 1, Math.floor((maxX - min.x) / TILE_SIZE));
        const firstRow = Math.max(0, Math.floor((minZ - min.y) / TILE_SIZE));
        const endRow = Math.min(rows - 1, Math.floor((maxZ - min.y) / TILE_SIZE));
        for (let column = firstColumn; column <= endColumn; column++) {
          for (let row = firstRow; row <= endRow; row++) {
            grid[column * rows + row].groundFaces.push(face);
          }
        }
      }
    }
    this.tiles.push(...grid.filter((tile) => tile.groundFaces.some((face) => face.isLawn)));
  }

  /** 用投影三角形计算采样点最上层的高度。道路、铺装或建筑在上方时不种草。 */
  private sampleLawn(tile: LawnTile, x: number, z: number): number | undefined {
    let height = -Infinity;
    let isLawn = false;
    for (const face of tile.groundFaces) {
      if (x < face.minX || x > face.maxX || z < face.minZ || z > face.maxZ) continue;
      const dx = x - face.x;
      const dz = z - face.z;
      const u = (dx * face.vZ - dz * face.vX) * face.inverseArea;
      const v = (face.uX * dz - face.uZ * dx) * face.inverseArea;
      if (u < -1e-7 || v < -1e-7 || u + v > 1.0000001) continue;
      const y = face.y + u * face.uY + v * face.vY;
      if (y > height + 1e-6 || (y >= height - 1e-6 && !face.isLawn)) {
        height = y;
        isLawn = face.isLawn;
      }
    }
    return isLawn ? height : undefined;
  }

  private buildTile(tile: LawnTile): void {
    tile.ready = true;
    const cols = Math.max(1, Math.round(tile.width / TUFT_SPACING));
    const rows = Math.max(1, Math.round(tile.depth / TUFT_SPACING));
    const dx = tile.width / cols;
    const dz = tile.depth / rows;
    const random = randomFor(Math.imul(Math.round(tile.x * 100), 198491317)
      ^ Math.imul(Math.round(tile.z * 100), 6542989));
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, cols * rows);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let count = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = tile.x + (col + 0.06 + random() * 0.88) * dx;
        const z = tile.z + (row + 0.06 + random() * 0.88) * dz;
        const y = this.sampleLawn(tile, x, z);
        if (y === undefined) continue;
        const patch = Math.sin(x * 1.06 + z * 0.73) * Math.cos(z * 1.06 - x * 0.36);
        const height = 0.65 + random() * 0.58 + patch * 0.22;
        const spread = 0.85 + random() * 0.56;
        const dry = Math.max(0, patch + random() * 0.55 - 0.35);
        dummy.position.set(x, y - 0.004, z);
        dummy.rotation.y = random() * Math.PI * 2;
        dummy.scale.set(spread, height, spread);
        dummy.updateMatrix();
        mesh.setMatrixAt(count, dummy.matrix);
        const brightness = 0.67 + random() * 0.27;
        color.setRGB(brightness + dry * 0.13, brightness, brightness - dry * 0.11);
        mesh.setColorAt(count, color);
        count++;
      }
    }
    if (count === 0) {
      mesh.dispose();
      return;
    }
    mesh.count = count;
    mesh.name = 'InteractiveLawnTile';
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    // 视锥裁剪的范围需要覆盖吹弯和踩弯后的草叶。
    if (mesh.boundingSphere) mesh.boundingSphere.radius += 0.3;
    tile.mesh = mesh;
    this.root.add(mesh);
  }

  public update(player: THREE.Vector3, time: number): boolean {
    this.releaseShaderProbe();
    const onGround = 1 - THREE.MathUtils.smoothstep(player.y - PLAYER_CONFIG.EYE_HEIGHT, 0.05, 0.39);
    this.walker.value.set(player.x, player.z, onGround);
    const stepDistance = Math.hypot(player.x - this.previousStep.x, player.z - this.previousStep.y);
    if (stepDistance > 3) {
      for (const step of this.footsteps.value) step.z = -10;
    }
    if (stepDistance > 3 || onGround < 0.5) {
      this.previousStep.set(player.x, player.z);
    } else if (stepDistance >= 0.42) {
      // 保存最近的踩踏点，草叶按照留下脚步后的时间恢复高度。
      this.footsteps.value[this.nextStep].set(player.x, player.z, time);
      this.nextStep = (this.nextStep + 1) % STEP_COUNT;
      this.previousStep.set(player.x, player.z);
    }

    let nextTile: LawnTile | undefined;
    let bestDistance = (GRASS_REACH + TILE_SIZE) ** 2;
    for (const tile of this.tiles) {
      const dx = player.x - THREE.MathUtils.clamp(player.x, tile.x, tile.x + tile.width);
      const dz = player.z - THREE.MathUtils.clamp(player.z, tile.z, tile.z + tile.depth);
      const distance = dx * dx + dz * dz;
      if (tile.mesh) tile.mesh.visible = distance < GRASS_REACH ** 2;
      if (!tile.ready && distance < bestDistance) {
        nextTile = tile;
        bestDistance = distance;
      }
    }
    // 每帧最多生成一块，避免草地集中构建时卡住启动和移动。
    if (nextTile) {
      this.buildTile(nextTile);
      if (nextTile.mesh) nextTile.mesh.visible = bestDistance < GRASS_REACH ** 2;
    }
    return nextTile !== undefined;
  }

  public dispose(): void {
    this.releaseShaderProbe();
    this.root.removeFromParent();
    for (const tile of this.tiles) tile.mesh?.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

import * as THREE from 'three';

type Random = () => number;

function radial(angle: number, radius: number, height: number): THREE.Vector3 {
  return new THREE.Vector3(Math.sin(angle) * radius, height, Math.cos(angle) * radius);
}

/** 把每种树形合成两份可实例化的网格，主枝末梢与叶簇共享坐标。 */
export function buildCamphor(random: Random, spread: number): {
  bark: THREE.BufferGeometry; foliage: THREE.BufferGeometry;
} {
  const wood: number[] = [], woodUV: number[] = [], woodIndices: number[] = [];
  const leaves: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = [];

  // 每段共用相邻的环。按枝长生成纵向 UV，避免细枝也拉伸一整张树皮。
  function branch(path: THREE.Vector3[], radii: number[], segments: number): void {
    let v = random();
    const start = wood.length / 3;
    const side = new THREE.Vector3(1, 0, 0);
    path.forEach((point, i) => {
      const axis = path[Math.min(path.length - 1, i + 1)].clone()
        .sub(path[Math.max(0, i - 1)]).normalize();
      const cross = new THREE.Vector3().crossVectors(axis, side).normalize();
      side.crossVectors(cross, axis).normalize();
      if (i) v += point.distanceTo(path[i - 1]) / 1.8;
      for (let j = 0; j <= segments; j++) {
        const a = 2 * Math.PI * j / segments;
        const r = radii[i] * (1 + 0.065 * Math.cos(5 * a + i * 0.24));
        const pos = point.clone().addScaledVector(side, r * Math.cos(a)).addScaledVector(cross, r * Math.sin(a));
        wood.push(pos.x, pos.y, pos.z);
        woodUV.push(j / segments * Math.min(1, radii[0] * 3.5), v);
        if (i && j) {
          const c = start + i * (segments + 1) + j;
          const b = c - segments - 1;
          woodIndices.push(b - 1, b, c, b - 1, c, c - 1);
        }
      }
    });
  }

  // 一片枝叶在中间隆起，法线从树冠内部向外展开，转动相机时看不到交叉的平面光斑。
  function spray(center: THREE.Vector3, extent: number, yaw: number, pitch: number): void {
    const first = leaves.length / 3;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, random() * 3, 'YXZ'));
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]]) {
      const local = new THREE.Vector3(u - 0.5, v - 0.5, u === 0.5 ? 0.145 : 0)
        .applyQuaternion(q).multiplyScalar(extent);
      const pos = center.clone().add(local);
      const n = center.clone().sub(new THREE.Vector3(0, 4.85, 0)).addScaledVector(local, 1.7);
      n.y = Math.max(-0.32, n.y + 0.8);
      n.normalize();
      leaves.push(pos.x, pos.y, pos.z);
      normals.push(n.x, n.y, n.z);
      uv.push(u, v);
    }
    for (let k = 0; k < 4; k++) indices.push(first + k, first + (k + 1) % 4, first + 4);
  }

  const trunk = [
    new THREE.Vector3(0, -0.06, 0), new THREE.Vector3(0, .24, 0),
    new THREE.Vector3(.03, .73, -.03), new THREE.Vector3(.08, 1.65, .02),
    new THREE.Vector3(.03, 2.3, .07), new THREE.Vector3(-.075, 3.12, .02),
    new THREE.Vector3(-.15, 4.28, -.16), new THREE.Vector3(.07, 5.42, -.18),
    new THREE.Vector3(.26, 6.7, -.27), new THREE.Vector3(.23, 7.58, .08),
  ];
  branch(trunk, [.43, .31, .265, .244, .234, .189, .137, .094, .054, .012], 14);
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3 + random() * .35;
    branch([radial(a, .125, .61), radial(a, .29, .12), radial(a, .74, -.09)], [.12, .14, .032], 6);
  }
  for (let i = 0; i < 13; i++) {
    const a = 2.4 * i + random() * .5;
    const t = i / 12;
    const joint = 4 + Math.floor(t * 4);
    const base = trunk[joint].clone().lerp(trunk[joint + 1], (i % 3) / 3);
    const length = (2.6 + random() * 1.1) * (1 - 0.78 * t * t) * spread;
    const tip = radial(a, length, 4.15 + t * 3.7 + random() * .85);
    const bend = base.clone().lerp(tip, .36).add(radial(a + 1.57, random() * .45, .23));
    const fork = bend.clone().lerp(tip, .47).add(radial(a - 1.57, .22, -.04));
    branch([base, bend, fork, tip], [.125 - t * .07, .09 - t * .044, .053, .012], 7);
    for (let k = 0; k < 5; k++) {
      const root = k < 2 ? bend : fork;
      const end = k === 4 ? tip : root.clone().lerp(tip, k < 2 ? .37 : .64)
        .add(radial(a + (k % 2 ? -1 : 1) * 1.3, .6 + random() * .68, random() * 1.45 - .22));
      if (end !== tip) {
        const elbow = root.clone().lerp(end, .58).add(radial(a, .16, -.07));
        branch([root, elbow, end], [.045, .027, .007], 5);
      }
      const size = 1.65 + random() * .7;
      for (let j = 0; j < 4; j++) {
        const angle = j * 2.4 + a;
        const offset = radial(angle, .25 + random() * .35, (random() - .45) * .83);
        spray(end.clone().add(offset), size, angle, j * .58 + random() * .47);
      }
    }
  }
  const bark = new THREE.BufferGeometry();
  bark.setAttribute('position', new THREE.Float32BufferAttribute(wood, 3));
  bark.setAttribute('uv', new THREE.Float32BufferAttribute(woodUV, 2));
  bark.setIndex(woodIndices);
  bark.computeVertexNormals();
  const foliage = new THREE.BufferGeometry();
  foliage.setAttribute('position', new THREE.Float32BufferAttribute(leaves, 3));
  foliage.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  foliage.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  foliage.setIndex(indices);
  return { bark, foliage };
}

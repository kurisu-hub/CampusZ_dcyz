import * as THREE from 'three';
import type { GameMode, MemoryPointData } from '../types';

interface MemoryMarkerVisual {
  data: MemoryPointData;
  group: THREE.Group;
  ring: THREE.Mesh;
  beacon: THREE.Mesh;
}

/**
 * 管理白天模式下的校园回忆打卡点光柱标识及玩家靠近触发检测
 */
export class MemoryPoints {
  private readonly root = new THREE.Group();
  private readonly markers: MemoryMarkerVisual[] = [];
  private elapsed = 0;

  constructor(scene: THREE.Scene, points: MemoryPointData[]) {
    this.root.name = 'MemoryPointsRoot';

    const ringGeo = new THREE.TorusGeometry(1.1, 0.08, 12, 32);
    const beaconGeo = new THREE.CylinderGeometry(0.18, 0.65, 3.6, 16, 1, true);

    for (const point of points) {
      const group = new THREE.Group();
      group.position.set(point.position.x, point.position.y, point.position.z);

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xffc857,
        emissive: 0xffa62b,
        emissiveIntensity: 0.75,
        roughness: 0.3,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.25;
      group.add(ring);

      const beaconMat = new THREE.MeshBasicMaterial({
        color: 0xffe082,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.y = 1.8;
      group.add(beacon);

      this.root.add(group);
      this.markers.push({ data: point, group, ring, beacon });
    }

    scene.add(this.root);
  }

  public setMode(mode: GameMode): void {
    this.root.visible = mode === 'day';
  }

  public update(
    delta: number,
    playerPos: THREE.Vector3,
    mode: GameMode
  ): MemoryPointData | null {
    if (mode !== 'day') {
      return null;
    }

    this.elapsed += delta;

    let closestPoint: MemoryPointData | null = null;
    let closestDistSq = Infinity;

    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      // 柔和的上下浮动与旋转动画
      m.ring.position.y = 0.28 + Math.sin(this.elapsed * 2.2 + i) * 0.14;
      m.beacon.rotation.y += delta * 0.8;

      const dx = playerPos.x - m.data.position.x;
      const dz = playerPos.z - m.data.position.z;
      const distSq = dx * dx + dz * dz;
      const radiusSq = m.data.radius * m.data.radius;

      if (distSq <= radiusSq && distSq < closestDistSq) {
        closestDistSq = distSq;
        closestPoint = m.data;
      }
    }

    return closestPoint;
  }
}

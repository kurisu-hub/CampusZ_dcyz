import * as THREE from 'three';
import type { GameMode, MemoryPointData } from '../types';

interface MemoryMarkerVisual {
  data: MemoryPointData;
  group: THREE.Group;
  crystal: THREE.Mesh;
  ringMesh: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
}

const HALO_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HALO_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec3 uColor;
  void main() {
    vec2 p = vUv - 0.5;
    float r = length(p) * 2.0;
    // 细窄柔和地面能量光环 + 脉动内圈
    float outerRing = exp(-pow((r - 0.86) * 29.0, 2.0));
    float innerPulse = exp(-pow((r - fract(uTime * 0.45) * 0.85) * 9.0, 2.0)) * (1.0 - r);
    float alpha = (outerRing * 0.6 + innerPulse * 0.13) * (1.0 - smoothstep(0.92, 1.0, r));
    gl_FragColor = vec4(uColor, alpha * 0.85);
  }
`;

/**
 * 白天模式校园回忆打卡点地标：
 * - 地面采用柔和脉冲光环（代替生硬粗圆环和遮挡视野的不透明大柱子）
 * - 悬空旋转半透明金色菱形路标晶体，精致不突兀
 */
export class MemoryPoints {
  private readonly root = new THREE.Group();
  private readonly markers: MemoryMarkerVisual[] = [];
  private elapsed = 0;

  constructor(scene: THREE.Scene, points: MemoryPointData[]) {
    this.root.name = 'MemoryPointsRoot';

    const ringGeo = new THREE.PlaneGeometry(3.4, 3.4);
    ringGeo.rotateX(-Math.PI / 2);
    const crystalGeo = new THREE.OctahedronGeometry(0.17, 0);

    for (const point of points) {
      const group = new THREE.Group();
      group.position.set(point.position.x, point.position.y, point.position.z);

      const ringMat = new THREE.ShaderMaterial({
        vertexShader: HALO_VERT,
        fragmentShader: HALO_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: Math.random() * 2.0 },
          uColor: { value: new THREE.Color(0xffcf6e) },
        },
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = 0.16;
      group.add(ringMesh);

      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0xffd166,
        emissive: 0xffa62b,
        emissiveIntensity: 1.35,
        roughness: 0.18,
        metalness: 0.75,
        transparent: true,
        opacity: 0.79,
        depthWrite: false,
      });
      const crystal = new THREE.Mesh(crystalGeo, crystalMat);
      crystal.position.y = 1.14;
      crystal.scale.set(0.8, 1.35, 0.8);
      group.add(crystal);

      this.root.add(group);
      this.markers.push({ data: point, group, crystal, ringMesh, ringMat });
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
      m.crystal.position.y = 1.14 + Math.sin(this.elapsed * 2.1 + i) * 0.08;
      m.crystal.rotation.y += delta * 1.1;
      m.ringMat.uniforms.uTime.value = this.elapsed + i * 0.4;

      const dx = playerPos.x - m.data.position.x;
      const dz = playerPos.z - m.data.position.z;
      const distSq = dx * dx + dz * dz;
      // 走近后保留地面提示，缩小悬浮标记以免遮住视野。
      const scale = THREE.MathUtils.smoothstep(distSq, 1, 16);
      m.crystal.scale.set(.8 * scale, 1.35 * scale, .8 * scale);
      const radiusSq = m.data.radius * m.data.radius;

      if (distSq <= radiusSq && distSq < closestDistSq) {
        closestDistSq = distSq;
        closestPoint = m.data;
      }
    }

    return closestPoint;
  }
}

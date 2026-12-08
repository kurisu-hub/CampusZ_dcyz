import * as THREE from 'three';

export type GameMode = 'day' | 'night';

export type ZombieState = 'run' | 'attack' | 'death';

export interface ColliderBox {
  id: string;
  box: THREE.Box3;
  walkable?: boolean;
}

export interface MemoryPointData {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  position: { x: number; y: number; z: number };
  radius: number;
}

export interface CampusBuildResult {
  campusGroup: THREE.Group;
  colliders: ColliderBox[];
  environmentMeshes: THREE.Object3D[];
  streetLampEmitters?: THREE.Vector3[];
  usedCustomModel: boolean;
  warning?: string;
}

export interface HudSnapshot {
  mode: GameMode;
  isPaused: boolean;
  isGameOver: boolean;
  health: number;
  maxHealth: number;
  kills: number;
  activeZombies: number;
  wave: number;
  remainingInWave: number;
  waveTotal: number;
  flashlightOn: boolean;
  activeMemory: MemoryPointData | null;
}

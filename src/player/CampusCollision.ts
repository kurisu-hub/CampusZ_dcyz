import type { ColliderBox } from '../types';

export const MAX_STEP_HEIGHT = 0.29;
const CONTACT_MARGIN = 0.012;

/** 从校园的米制碰撞盒中查询脚下可落脚的台阶和楼板，以及挡住身体的墙或顶面。 */
export class CampusCollision {
  private readonly walkable: readonly ColliderBox[];

  constructor(private readonly colliders: readonly ColliderBox[]) {
    this.walkable = colliders.filter((collider) => collider.walkable);
  }

  private overlapsXZ(collider: ColliderBox, x: number, z: number, radius: number): boolean {
    const { min, max } = collider.box;
    return x + radius > min.x && x - radius < max.x && z + radius > min.z && z - radius < max.z;
  }

  public groundAt(x: number, z: number, maxHeight: number, radius: number): number {
    let height = 0;
    for (const collider of this.walkable) {
      const top = collider.box.max.y;
      if (top <= maxHeight && top > height && this.overlapsXZ(collider, x, z, radius)) height = top;
    }
    return height;
  }

  public isBlocked(x: number, z: number, feet: number, radius: number, bodyHeight: number): boolean {
    for (const collider of this.colliders) {
      const { min, max } = collider.box;
      if (max.y > feet + CONTACT_MARGIN && min.y < feet + bodyHeight - CONTACT_MARGIN
        && this.overlapsXZ(collider, x, z, radius)) return true;
    }
    return false;
  }

  public ceilingAt(x: number, z: number, start: number, end: number, radius: number): number {
    let height = Infinity;
    for (const collider of this.colliders) {
      const bottom = collider.box.min.y;
      if (bottom >= start - CONTACT_MARGIN && bottom < end && bottom < height
        && this.overlapsXZ(collider, x, z, radius)) height = bottom;
    }
    return height;
  }
}

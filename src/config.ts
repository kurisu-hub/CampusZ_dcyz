import type { MemoryPointData } from './types';

/**
 * 外部自定义校园模型开关：
 * 将 Blender 导出的 `campus.glb` 放入 `public/models/` 后，
 * 把此值改为 `true` 即可自动加载并替换默认的占位几何体校园场景。
 */
export const USE_CUSTOM_CAMPUS_MODEL = false;

export const CAMPUS_CONFIG = {
  USE_CUSTOM_CAMPUS_MODEL,
  CUSTOM_MODEL_PATH: '/models/campus.glb',
  DRACO_DECODER_PATH: '/draco/',
  WORLD_SIZE: 100,
  HALF_WORLD: 50,
} as const;

export const PLAYER_CONFIG = {
  EYE_HEIGHT: 1.7,
  BODY_HEIGHT: 1.85,
  RADIUS: 0.45,
  WALK_SPEED: 6.2,
  SPRINT_SPEED: 10.8,
  JUMP_SPEED: 7.4,
  GRAVITY: 21.0,
  MAX_HEALTH: 100,
  SPAWN_POSITION: { x: 0, y: 1.7, z: 22 },
} as const;

export const ZOMBIE_CONFIG = {
  SPAWN_INTERVAL: 2.6,
  MAX_ACTIVE: 16,
  MIN_SPAWN_DIST: 18,
  MAX_SPAWN_DIST: 42,
  MIN_SPEED: 2.6,
  MAX_SPEED: 4.0,
  MAX_HEALTH: 100,
  RADIUS: 0.42,
  ATTACK_RANGE: 1.65,
  ATTACK_DAMAGE: 15,
  ATTACK_COOLDOWN: 1.0,
} as const;

export const WEAPON_CONFIG = {
  DAMAGE: 35,
  FIRE_COOLDOWN: 0.16,
  MAX_RANGE: 85,
} as const;

/**
 * 白天·回忆母校模式打卡点配置
 * 后续替换为真实校园模型后，只需调整各打卡点的 position 坐标即可。
 */
export const MEMORY_POINTS: MemoryPointData[] = [
  {
    id: 'main-building',
    title: '主教学楼',
    subtitle: '记忆坐标 · 01',
    description:
      '清晨七点的早读声、黑板槽里落满的粉笔灰，还有下课铃响起瞬间涌出走廊的欢声笑语，都留在了这座大楼的每一级台阶上。',
    position: { x: 0, y: 0, z: -13.5 },
    radius: 6.5,
  },
  {
    id: 'playground-stands',
    title: '操场看台',
    subtitle: '记忆坐标 · 02',
    description:
      '夏末傍晚的橘红色晚霞洒在塑胶跑道上，坐在看台吹着晚风聊着遥远的未来，好像那时候的时间永远也用不完。',
    position: { x: 31.5, y: 0, z: 14 },
    radius: 7.0,
  },
  {
    id: 'second-building',
    title: '第二教学楼',
    subtitle: '记忆坐标 · 03',
    description:
      '晚自习亮到十点的灯光、考前临时抱佛脚的笔记本，窗外偶尔掠过的晚风见证了无数个安静又闪光的夜晚。',
    position: { x: -16.5, y: 0, z: 8 },
    radius: 6.5,
  },
  {
    id: 'central-plaza',
    title: '校园中心广场',
    subtitle: '记忆坐标 · 04',
    description:
      '欢迎回到母校！沿着熟悉的主干道四处走走吧，或者按下 M 键切换至黑夜模式，体验紧张刺激的校园守卫战。',
    position: { x: 0, y: 0, z: 8 },
    radius: 5.5,
  },
];

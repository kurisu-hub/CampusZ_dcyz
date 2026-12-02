import type { MemoryPointData } from './types';

/**
 * 外部自定义校园模型开关：
 * 将 Blender 导出的 `campus.glb` 放入 `public/models/` 后，
 * 把此值改为 `true` 即可自动加载并替换默认的占位几何体校园场景。
 */
export const USE_CUSTOM_CAMPUS_MODEL = true;

export const CAMPUS_CONFIG = {
  USE_CUSTOM_CAMPUS_MODEL,
  CUSTOM_MODEL_PATH: '/models/campus.glb',
  DRACO_DECODER_PATH: '/draco/',
  // 占位场景尺寸 (100m x 100m)
  WORLD_SIZE: 100,
  HALF_WORLD: 50,
  // 真实校园模型漫游边界 (基于 926x461px * 0.55m/px ≈ 509m x 254m 校准)
  HALF_WORLD_X: USE_CUSTOM_CAMPUS_MODEL ? 248 : 50,
  HALF_WORLD_Z: USE_CUSTOM_CAMPUS_MODEL ? 116 : 50,
} as const;

export const PLAYER_CONFIG = {
  EYE_HEIGHT: 1.7,
  BODY_HEIGHT: 1.85,
  RADIUS: 0.45,
  WALK_SPEED: USE_CUSTOM_CAMPUS_MODEL ? 8.5 : 6.2,
  SPRINT_SPEED: USE_CUSTOM_CAMPUS_MODEL ? 16.0 : 10.8,
  JUMP_SPEED: 7.4,
  GRAVITY: 21.0,
  MAX_HEALTH: 100,
  // 真实校园出生点位于南正大门门前广场（卫星图红圈处），正面向北看清正大门门楼与校门大道
  SPAWN_POSITION: USE_CUSTOM_CAMPUS_MODEL
    ? { x: -40.7, y: 1.7, z: 109.5 }
    : { x: 0, y: 1.7, z: 22 },
} as const;

export const ZOMBIE_CONFIG = {
  MODEL_PATH: '/models/zombie.glb',
  /** 目标角色站立高度（米），加载 Mixamo 模型时自动按此高度归一化 */
  TARGET_HEIGHT: 1.82,
  /** 模型初始朝向修正：Blender +Y 朝前导出 +Y Up 后对应 Three.js -Z，需旋转 Math.PI 面向玩家 */
  MODEL_YAW_OFFSET: Math.PI,
  ANIM_NAMES: {
    RUN: 'Run',
    ATTACK: 'Attack',
    DEATH: 'Death',
  },
  MIN_SPAWN_DIST: 20,
  MAX_SPAWN_DIST: 48,
  BASE_MIN_SPEED: 2.8,
  BASE_MAX_SPEED: 3.8,
  SPEED_INCREASE_PER_WAVE: 0.35,
  MAX_SPEED_CAP: 7.4,
  BASE_WAVE_COUNT: 6,
  COUNT_INCREASE_PER_WAVE: 4,
  BASE_SPAWN_INTERVAL: 2.0,
  MIN_SPAWN_INTERVAL: 0.75,
  MAX_CONCURRENT_BASE: 10,
  MAX_CONCURRENT_CAP: 24,
  WAVE_BREAK_SECONDS: 3.2,
  MAX_HEALTH: 100,
  RADIUS: 0.45,
  /** 靠近玩家 1.8 米内切换 Attack 动画并造成伤害 */
  ATTACK_RANGE: 1.8,
  /** 离开该距离后从 Attack 切回 Run（滞回区间防止临界抖动） */
  ATTACK_EXIT_RANGE: 2.2,
  ATTACK_DAMAGE: 15,
  ATTACK_COOLDOWN: 1.15,
  /** 死亡动画结束后（或触发死亡 2 秒后）开始淡出 */
  DEATH_FADE_DELAY: 2.0,
  DEATH_FADE_DURATION: 0.8,
} as const;

export const WEAPON_CONFIG = {
  DAMAGE: 35,
  HEADSHOT_MULTIPLIER: 1.5,
  HEADSHOT_HEIGHT_THRESHOLD: 1.38,
  FIRE_COOLDOWN: 0.16,
  MAX_RANGE: 110,
} as const;

/**
 * 白天·回忆母校模式打卡点配置
 * 坐标已按卫星图实测像素换算为 Three.js 世界坐标 (1 单位 = 1 米)
 */
export const MEMORY_POINTS: MemoryPointData[] = USE_CUSTOM_CAMPUS_MODEL
  ? [
      {
        id: 'south-gate-blvd',
        title: '母校南正大门与迎宾大道',
        subtitle: '记忆坐标 · 01',
        description:
          '欢迎回到母校！穿过熟悉的正大门，左侧是镌刻校训的景观巨石与迎宾国旗台，右侧是校园文化宣传栏，顺着林荫大道往里走便是教学楼与大操场。按 M 键可随时切换【黑夜·校园打僵尸】模式！',
        position: { x: -40.7, y: 0, z: 86.0 },
        radius: 12.0,
      },
      {
        id: 'main-building-plaza',
        title: '主教学楼与南侧林荫凉亭',
        subtitle: '记忆坐标 · 02',
        description:
          '对称舒展的主教学楼前，林荫花园与中心凉亭把阳光筛成细碎的光斑。每天清晨穿过这里走上台阶的脚步声，是母校最熟悉的节拍。',
        position: { x: -101.8, y: 0, z: 10.0 },
        radius: 11.0,
      },
      {
        id: 'stadium-400m',
        title: '400 米标准操场与篮球场',
        subtitle: '记忆坐标 · 03',
        description:
          '放学后的篮球撞击篮板声、晚霞下的八百米体测，还有运动会时主席台传来的加油广播，都留在这一圈红色跑道里。',
        position: { x: 56.0, y: 0, z: 2.0 },
        radius: 12.0,
      },
      {
        id: 'observatory-garden',
        title: '天文台科技楼与中心花坛',
        subtitle: '记忆坐标 · 04',
        description:
          '楼顶那座白色天文台圆顶是母校最具辨识度的剪影。课间绕着圆形花坛和水池散步，抬头就能望见它静静守望着校园。',
        position: { x: -86.9, y: 0, z: -45.4 },
        radius: 10.5,
      },
      {
        id: 'west-auditorium',
        title: '西南大礼堂广场',
        subtitle: '记忆坐标 · 05',
        description:
          '开学典礼、文艺汇演、百日誓师与毕业晚会——无数次全场熄灯后亮起的手电筒星海，都在这座大礼堂里定格。',
        position: { x: -169.0, y: 0, z: 11.5 },
        radius: 10.5,
      },
    ]
  : [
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

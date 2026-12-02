# CampusZ - 3D 校园互动项目（回忆母校漫游 & 夜晚打僵尸）

基于 **Vite + TypeScript + 原生 Three.js** 搭建的模块化 3D 校园互动项目，支持第一人称漫游、建筑防穿墙碰撞、昼夜双模式一键切换、夜晚打僵尸射击系统，并预留 Blender `.glb` + Draco 压缩模型一键替换接口。

## 目录结构

```text
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── public/
│   ├── draco/                  # 本地 Draco 解码器（供 DRACOLoader 使用）
│   └── models/                 # 存放 Blender 导出的 campus.glb 模型
│       └── README.md
└── src/
    ├── main.ts                 # 应用入口与主循环编排
    ├── config.ts               # 全局配置（含 USE_CUSTOM_CAMPUS_MODEL 开关与打卡点配置）
    ├── types.ts                # 公共 TypeScript 类型定义
    ├── style.css               # HUD 与菜单样式
    ├── scene/
    │   ├── CampusScene.ts      # 场景、相机、渲染器与昼夜光照/雾效
    │   ├── CampusBuilder.ts    # 占位校园场景构建 + GLTFLoader/DRACOLoader 外部模型加载
    │   └── MemoryPoints.ts     # 白天模式回忆打卡点光柱与靠近检测
    ├── player/
    │   └── PlayerController.ts # PointerLockControls 第一人称移动/跳跃/碰撞/手电筒
    ├── zombie/
    │   ├── ZombieManager.ts    # 黑夜僵尸刷新、追踪避障、血量与近战伤害
    │   └── WeaponSystem.ts     # 黑夜射线检测射击、枪口闪光、后坐力与音效
    └── ui/
        └── HudManager.ts       # 顶部栏、准星、血条、回忆卡片、暂停与结算菜单
```

## 快速启动

```bash
npm install
npm run dev
```

启动后在浏览器访问终端显示的地址（默认 `http://localhost:5173`）。

## 操作说明

- `W / A / S / D`：前后左右移动
- `Shift`：奔跑
- `Space`：跳跃
- `鼠标`：第一人称旋转视角
- `M` 或点击左上角按钮：一键切换 **白天·回忆母校** / **黑夜·校园打僵尸** 模式
- `左键`（仅黑夜模式）：屏幕中心射线射击
- `F`（仅黑夜模式）：开关手电筒
- `ESC`：解锁鼠标并呼出暂停菜单

## 替换为 Blender 自定义模型

1. 将 Blender 导出的校园模型命名为 `campus.glb` 放入 `public/models/campus.glb`。
2. 打开 `src/config.ts`，将 `USE_CUSTOM_CAMPUS_MODEL` 改为 `true`。
3. 刷新页面即可自动加载模型并为建筑网格生成碰撞盒（若文件暂不存在，会自动回退至占位场景）。

# 外部 3D 模型目录 (`public/models/`)

将 Blender 导出的校园场景模型放置在此目录中，即可替换默认的几何体占位场景。

## 替换步骤

1. 在 Blender 中制作校园模型，确保单位为 **1 单位 = 1 米**，地面大致位于 `Y = 0` 平面。
2. 导出为 **glTF 2.0 (`.glb`)** 格式（推荐勾选 Draco 压缩，本项目已内置 `DRACOLoader` 及本地解码器 `public/draco/`）。
3. 将文件命名为 `campus.glb` 并放入本目录：`public/models/campus.glb`。
4. 打开 `src/config.ts`，将 `USE_CUSTOM_CAMPUS_MODEL` 修改为 `true`。

## 碰撞盒自动识别约定

加载 `campus.glb` 时，`CampusBuilder` 会自动遍历模型中的网格（Mesh）生成 AABB 碰撞盒：
- 名称中包含 `ground`、`floor`、`terrain`、`road`、`grass`、`track`、`no_collider`（不区分大小写）的网格**不会**生成阻挡碰撞，玩家可在其上行走。
- 其他建筑、围墙、栏杆等网格会自动生成阻挡碰撞体，防止玩家穿墙。
- 如果你想用专门的简化不可见碰撞体，可以将碰撞网格命名为 `collider_xxx`，系统会将其隐藏但保留碰撞检测。

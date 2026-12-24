# Agent Note: 用 Lucide React 渲染通用图标

Status: implemented

## Problem

工作台、流程图和审批共用 `Icon`。每次扩充手写路径都要自行绘制和核对，图标形状也需要单独维护。

## Decision

Web 应用锁定 `lucide-react`，用静态命名导入和现有语义名称映射通用图标。适配组件维持尺寸、线宽、颜色和辅助技术语义。品牌、加载指示器和 React Flow 控件继续使用各自的图形来源。Vite 随应用打包映射所用组件，并从安装包逐字节复制完整许可证到 `dist/licenses/lucide-react.txt`。重新评估条件见[决策记录](../../../../docs/decisions/README.md)。[前端设计清理](../simplification/2026-12-24-frontend-design-cleanup.md)中的状态文字及窄屏控件要求仍适用。

## Alternatives considered

- 手写 SVG 可以节省一项依赖并精确控制形状，但扩充图标仍需维护路径。
- Heroicons 的 24 px 线框系列适合导航和表单。Lucide 对流程、Git、终端与审查的语义覆盖更贴近现有命名。
- Phosphor 的多字重适合混用填充风格。Lucide 的可调线宽适合继续沿用现有的 1.7 线宽。

## Consequences

日常扩充只需调整映射。生产 JS 用相同的 Node `gzipSync` 参数压缩后，从 321,219 增至 325,670 字节，增加 4,451 字节。比对实际构建代码与安装包的图标数据，打包的 51 个 Lucide 图标与映射引用完全一致，许可证与安装包原件逐字节一致。

升级依赖时需要复查导出名称、图标形状和许可证。Chromium 布局与键盘用例覆盖桌面和窄屏，独立图标的标题语义由组件测试覆盖。不同屏幕阅读器的实际朗读需要手工验证。

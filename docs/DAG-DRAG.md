# DAG 拖拽：把"拖卡片"翻译成"改依赖"，或只挪位置

## 一、为什么不能直接拖坐标

`renderDag()` 里的 `pos[id]` 是**渲染时按依赖层级现算的派生量**；后端 `contracts.Task` 与
`orchestrator.py` 都没有"坐标"字段，只认 `depends_on` + 编排策略。因此：

- 只改内存里的 x/y，下一次重绘必然弹回原位，用户会以为拖拽失效；
- 把坐标传给 `/api/reorchestrate` 等于没传，后端不会据此改变批次。

所以拖拽的正确心智是"**拉一根依赖线**"，不是"摆一张卡片"。

## 二、语义映射（唯一口径）

| 用户动作 | 语义变更 | 后端是否认 |
|---|---|---|
| 把 A 拖到 B 卡片上 | `A.depends_on += B`（B → A） | 认，图算法原生输入 |
| 把 A 从 B 上拖走 | `A.depends_on.remove(B)` | 认 |
| 把 A 拖到空白处 | `A.depends_on = []`（成为起点任务） | 认 |
| 同层内左右挪动 | 想表达"先执行 A" | **不认**：`Task` 无手工顺序字段，会被策略重算抹掉 |

`depends_on` 里含 B 表示"A 要等 B"，与 DAG 箭头 B → A 方向一致。

## 三、三层职责（不侵入他人独占文件）

| 层 | 文件 | 职责 |
|---|---|---|
| 语义参考实现 | `dag_drag.py`（可视化侧独占） | `apply_drag()` 纯函数：建边/删边/清空、成环拒绝并给出环路、重复幂等、自依赖拦截、不改入参 |
| 前端语义 | `web/index.html` 中 `DAG_DRAG_SEMANTICS_BEGIN/END` 标记的 `dragGate()` | 与 Python 同签名同输出结构；不引用 DOM，便于抽取测试 |
| 对账门禁 | `tests/test_dag_drag.py` | Python 语义单测 + 用同一批向量在 Node 里跑前端 `dragGate()` 逐字段比对 |

前端交互只做两件事：指针拖动与视觉反馈（`bindDagDrag`、`undoLastDrag`，交互绑定区），
以及把结果交给**现有** `rePlan()` 闭环做环检测、追溯门禁、新版本计划与 `plan_diff`。
`graph.py` / `orchestrator.py` / `contracts.py` 一行未改；服务接口也未新增。

## 四、交互行为

- **入口**：仅"单任务"视图可用。默认的按类型/批次分组视图渲染的是聚合卡片，没有单任务节点，
  页脚提示会说明"切到任务视图后可拖动"。
- **反馈**：拖动时源卡片加深描边、目标卡片虚线吸附高亮，并有一条跟随光标的虚线；
  悬停压暗效果在拖动中自动让位给吸附高亮。
- **拒绝**：自依赖、未知任务、会成环时只记事件流错误并给出环路（如 `A → C → B → A`），
  `state.tasks` 保持不变，不触发重排。
- **幂等**：重复拖到已有依赖上不产生变更、不重排。
- **撤销**：每次成功拖动前用 `dragSnapshot()` 深拷贝快照，页脚「撤销拖动」按钮恢复依赖并重排；
  一次拖动 = 一次可撤销操作。
- **点击兼容**：拖动后 350ms 内吞掉 click，避免误开任务详情抽屉；纯点击照旧看详情。

## 五、手动移动位置（纯视图，不重排）

依赖图和任务卡片还可以"真的挪位置"，但它是**本屏布局偏好**，不是编排语义。
工具条上的「调整依赖 / 移动位置」开关决定这一次拖动的含义：

| 模式 | 拖动结果 | 是否触发 `rePlan()` |
|---|---|---|
| 调整依赖（默认） | 改 `depends_on`，重算批次与 `plan_diff` | 是 |
| 移动位置 | 只改 `state.dagPositions` 里的 x/y，连线实时跟随 | **否** |

- 位置覆盖由 `applyDagPosition()` 在 `renderDag()` 里套到派生坐标上；
  `moveDagPosition()` 负责增量更新并钳制在画布内。两者在 `DAG_LAYOUT_SEMANTICS_BEGIN/END`
  纯函数块里，与 `dragGate()` 分开，避免把"挪位置"误当成"改依赖"。
- 手动位置**不进任务数据、不进 `/api/reorchestrate` 请求**，所以 `graph.py`、`orchestrator.py`、
  `contracts.py` 和后端接口都不用改；任务对象里没有 `x`/`y` 字段。
- 新计划到达时（`applyResult()`）自动清空位置覆盖：层级变了，旧坐标会指到别的任务上。
  页脚「重置布局」也可以随时清掉覆盖、恢复自动布局。
- 分组视图没有单任务节点，两种拖拽都不启用。
- `visual_guard.py` 把「移动布局」纳入第六类契约，缺模式开关、重置按钮或位置纯函数都会红灯。

## 六、验证

```bash
py -3 -X utf8 dag_drag.py            # 无输出，模块只提供函数
py -3 -X utf8 -m unittest tests.test_dag_drag -v     # 15 条（含依赖与位置两组 Node 对账）
py -3 -X utf8 visual_guard.py                        # 6 类契约含「拖拽重排」「移动布局」
py -3 -X utf8 run_tests.py                           # 全量分层回归
```

CI 对应 `DAG drag semantics gate` 与 `Visual structure gate` 两个步骤；本机有 Node 时
对账测试自动执行，没有 Node 时跳过对账（Python 语义门禁仍跑）。

## 七、明确未做

- 同层内的手工执行顺序：需要给 `contracts.Task` 新增字段并与策略表对齐，属于④的独占文件，
  须全员评审后再做。
- 坐标持久化（写回项目档案 / 刷新后仍保留）：当前只在本会话内生效，重排后自动清空。
  它仍是派生布局之上的视图覆盖，不能当作编排指令。
- 探索节点并行沙盒、失败重排驱动 Router：属 Router 阶段 3/4，见 `docs/NODE-CONTRACT-AND-ROUTER.md`。

# 可视化结构守卫

> 归属：可视化分块（张吴博）。交付物：三屏展示、DAG/泳道、台账表、等你处理卡片、DAG 拖拽重排、移动布局。

## 为什么需要它

分工表里「可视化」这一行的难点写得很直白：

- **单文件两人共管** —— `web/index.html` 由展示渲染与交互绑定两套函数共用，改动容易互相覆盖；
- **浏览器实测难自动化** —— 真正的交互检查（`scripts/check_preview.cjs`）要 Playwright + Edge/Chrome、起进程、锁端口，CI 里不稳定。

守卫取的是另一条路：**不启浏览器，只读 HTML 文本，把六类交付物变成可断言的契约**。
它查的是"东西还在不在、有没有被谁覆盖"，不是"按钮点下去对不对"——后者仍归 Playwright 脚本，两者互补。

## 单一来源

`visual_guard.py` 的 `CONTRACT` 既是交付物清单（人读）也是门禁规则（机器跑），避免
"文档说有三屏，代码里其实删了一个"的漂移。六类契约：

| 交付物 | 断言的关键锚点 |
|---|---|
| 三屏展示 | `pane-spec/tasks/plan/quality/runs`、tab `data-pane`、渲染函数、`.tabs/.panes/.pane` |
| DAG/泳道 | `dagBox`、`segDir`、`segView`、`heatLegendBox`、`renderDag`、`renderDagGrouped`、SVG 与关键路径链 |
| 台账表 | `defectLedgerMarkup`、`.dl-t/.dl-m`、"缺陷台账"标记 |
| 等你处理卡片 | `attentionPanel`、`nAttention`、`loadAttention`、`focusAttentionItem`、`/api/attention` |
| DAG 拖拽重排 | `dagUndoDrag`、`dagDragHint`、`dragGate`、`dragPath`、`bindDagDrag`、`DAG_DRAG_SEMANTICS_BEGIN` |
| 移动布局 | `segDragMode`、`dagResetLayout`、`applyDagPosition`、`moveDagPosition`、`DAG_LAYOUT_SEMANTICS_BEGIN`、`state.dagPositions` |

## 检查项与严重度

阻断项（红了 CI 必须修）：

- 交付物的 id / 函数缺失
- 函数重复定义（两人共管互相覆盖的典型症状）
- DOM id 重复（模板占位符 `${...}` 除外）
- tab 指向不存在的 pane，或 pane 没有对应 tab

警告项（只提示、不红灯）：文本标记漂移，例如"等你处理"改成"待你处理"——
这类是文案调整，不该把 CI 卡死。

## 怎么用

```bash
py -3 -X utf8 visual_guard.py                 # 直接检查默认 web/index.html
py -3 -X utf8 visual_guard.py path/to/other.html
py -3 -X utf8 run_tests.py --layer 可视化守卫层
```

CI 的 `Visual structure gate` 步骤会先跑守卫，再跑 `tests/test_visual_guard.py`。

测试里除了对真实页面跑一遍，还用**变异样本**验证守卫真的有效：删掉 `dagBox`、
把 `renderDag` 再定义一次、制造重复 id、把 tab 改成悬空、抹掉台账标记——每一种都必须被拦下。
只有证明能抓到问题，这份门禁才有意义。

## 已经抓到并修掉的真实问题

`rosterPick` 按钮在"选专家"和"调整"两个渲染分支里各写了一次 `id="rosterPick"`。
运行时同一时刻只显示一个，所以没炸；但重复 id 让静态检查和 DOM 查询都分不清是谁，
正是"改动互相覆盖"的隐患。已改成 `data-roster-pick` 属性选择器，并删掉守卫里为它开的例外——
守卫不该为坏习惯让步。

## 与节点契约可视化的关系

「自动化验证」屏的「节点契约与证据门禁」卡片，把 `node_contract.py` 的契约注册表和
`router.py` 的证据门禁结果渲染成只读台账。它挂在已有的"刷新证据"链路上，不新增 tab、
不新增按钮，也不改交互绑定区里别人的函数。契约内容来自后端单一来源，前端不重写口径。

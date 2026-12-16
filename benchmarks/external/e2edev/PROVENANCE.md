# 数据来源：E2EDev（S4 用）

抓取日期：2026-12-15。抓取方式：`raw.githubusercontent.com` 单文件下载。

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/SCUNLP/E2EDev` |
| 分支 | `main`（未锁 commit，原因同上：本机不能 clone） |
| 数据集目录 | `E2EDev_data/E2ESD_Bench_XX/`（本项目只取 `E2ESD_Bench_07`） |
| 许可证 | 上游用于研究评测；本目录只放一个项目的切片，不再分发整仓 |

## 取了什么

| 文件 | 用途 |
|---|---|
| `prompt.txt` / `requirment_with_tests.json` | 需求原文 + 场景与 step 实现（`spec_text` 与卷子的来源） |
| `source_projcet/index.html`、`script.js`、`style.css` | 被评测的网页（"参考实现"），同时也是负控的基底 |
| `source_projcet/annotation/1/feature_*.feature` + `step_*.py` | 需求 1 的 6 个场景**原件**（适配器优先用原件，不用 JSON 里的转述） |
| `source_projcet/annotation/1/requirement.txt` | 需求 1 原文 |
| `source_projcet/info/`、`requirements.json`、`web_application_analysis.json`、`snap.PNG` | 上游自带说明，仅作参考，不参与判分（`info/` 搭台时排除） |

## 需求 1 的规模

6 个场景（`feature_1`…`feature_6`）。项目共 4 条需求（`requirment_with_tests.json` 里
`1/2/3/4`），本次只接需求 1，其余留给 S5。

## 已知性质（实测，写在这里免得下次当 bug 查）

- 6 个场景都只断言界面结构，**抽掉 `script.js` 后仍然 6/6 通过**。所以自检的负控用
  "把 `index.html` 掏空"（0/6 挂），不用"抽脚本"。
- 卷子里的 `file_path` / `file://` 写的是作者机器上的 `/Users/lingyao/...`，必须由适配器
  在**落地副本**里重写成绝对 URI；卷子原文一字未动。

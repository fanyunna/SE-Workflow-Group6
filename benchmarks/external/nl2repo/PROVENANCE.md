# 数据来源：NL2Repo-Bench（S3 用）

抓取日期：2026-12-15。抓取方式：`raw.githubusercontent.com` 单文件下载
（本机 `git clone` 被连接重置，见 `docs/评测基线.txt`）。

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/multimodal-art-projection/NL2RepoBench` |
| 分支 | `main`（未锁 commit：上游未提供带 commit 的 raw 地址；抓取日期见上） |
| 任务目录 | `test_files/<任务名>/`（`start.md`、`test_files.json`、`test_commands.json`） |
| 许可证 | 上游仓库自述用于研究评测；本目录只放评测所需的最小切片（题面、卷子、参考实现），不再分发整仓 |

## schema（有效实例）

| 文件 | 来源 |
|---|---|
| `start.md` | 上游 `test_files/schema/start.md`（31852 字，原样） |
| `test_files.json` / `test_commands.json` | 同上 |
| `tests/test_schema.py` | 上游 `test_files/schema/tests/test_schema.py`（卷子，只读） |
| `reference/schema/__init__.py` | PyPI `schema==0.7.8` 的 sdist 源码包（`schema/__init__.py`） |
| `reference/LICENSE-MIT` | 同 sdist。**必须有**：卷子里 `test_validate_file` 会 `open('LICENSE-MIT')`，题面 `start.md` 的目录树里也列了这个文件 |

## six（污染实例，留作实证）

| 文件 | 来源 |
|---|---|
| `start.md` / `test_files.json` / `test_commands.json` | 上游 `test_files/six/` |
| `tests/test_six.py` | 上游 `test_files/six/test_six.py`（卷子，只读） |
| `reference/six.py` | PyPI `six==1.17.0` 的 sdist |

这个实例在本机**永远判不出负**：`behave` 的依赖里就装着 `six`，用户站点目录里有一份，
空工作区也能 `import six`。不是适配器写错了，是本地没有干净沙箱。要么换 venv/容器，
要么换宿主没装的任务——现在用 `schema`。

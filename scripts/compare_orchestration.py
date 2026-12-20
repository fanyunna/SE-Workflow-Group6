"""四种编排策略对比：离线跑同一份规格，输出 Markdown 表格。

不调模型、不烧额度，只比较编排层自身的行为差异：批次数、关键路径、
串行排期、并行节省、阻塞数和并列关键路径数量。

用法：
    py -3 scripts/compare_orchestration.py
    py -3 scripts/compare_orchestration.py --spec examples/spec_case_b.md --wip 2
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

os.environ.setdefault("SE_WORKFLOW_OFFLINE", "1")

from config import DecomposeConfig, OrchestrateConfig, STRATEGIES  # noqa: E402
from pipeline import Pipeline  # noqa: E402

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # 老解释器或已重定向
    pass


def main() -> None:
    parser = argparse.ArgumentParser(description="对比四种编排策略")
    parser.add_argument("--spec", default=str(ROOT_DIR / "examples" / "spec_case_a.md"),
                        help="规格文件路径")
    parser.add_argument("--max-parallel", type=int, default=3, help="并行上限")
    parser.add_argument("--wip", type=int, default=0, help="单角色并行上限，0 表示不限")
    args = parser.parse_args()

    spec_text = Path(args.spec).read_text(encoding="utf-8")
    rows = [
        "| 策略 | 标识 | 批次 | 关键路径(人日) | 串行排期(人日) | 并行节省(人日) | 阻塞 | 并列关键路径 |",
        "|---|---|---:|---:|---:|---:|---:|---:|",
    ]
    for key, meta in STRATEGIES.items():
        result = Pipeline().run(
            spec_text,
            DecomposeConfig(),
            OrchestrateConfig(
                strategy=key,
                max_parallel=args.max_parallel,
                per_role_wip_limit=args.wip,
            ),
        )
        if not result.get("ok"):
            rows.append(f"| {meta['label']} | `{key}` | — | — | — | — | — | 失败：{result.get('error', '')} |")
            continue
        plan = result["plan"]
        st = plan.get("stats") or {}
        rows.append(
            f"| {meta['label']} | `{key}` | "
            f"{len(plan.get('batches') or [])} | "
            f"{st.get('critical_path_days', 0)} | "
            f"{st.get('scheduled_wall_days', 0)} | "
            f"{st.get('parallel_saving_days', 0)} | "
            f"{st.get('blocked_count', 0)} | "
            f"{len(st.get('critical_paths') or [])} |"
        )

    print("\n".join(rows))
    print("\n> 离线模板模式，不调用模型；数字来自 plan.stats。")


if __name__ == "__main__":
    main()

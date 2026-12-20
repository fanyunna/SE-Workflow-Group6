"""Entry point shipped inside a real-application delivery package."""

import json
import sys
from pathlib import Path


def main():
    if sys.version_info < (3, 10):
        print("请使用 Python 3.10 或更新版本启动交付应用。", file=sys.stderr)
        return 1

    from sandbox_deploy import run_packaged_release

    runtime = Path(__file__).resolve().parent
    try:
        options = json.loads((runtime / "launch.json").read_text(encoding="utf-8"))
        run_packaged_release(runtime.parents[1], requires_persistence=options["requires_persistence"])
    except KeyboardInterrupt:
        return 0
    except (OSError, ValueError, KeyError) as exc:
        print(f"交付应用启动失败：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

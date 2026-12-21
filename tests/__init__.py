"""让 tests 成为常规包，而不是依赖 PEP 420 命名空间包。

为什么要显式放一个 __init__.py：
  有些环境（例如本机 Python 3.14）的 site-packages 里装了同名的 `tests` 包。
  命名空间包会继续沿 sys.path 往后找，遇到那个常规包就采用它，
  于是 `python -m unittest tests.test_x` 和
  `unittest discover -s tests` 里的 `from tests.test_x import ...`
  都会导到错误位置，测试红在环境差异而不是代码上。
  显式声明常规包后，项目根目录（sys.path 首位）的 tests 优先，
  分层入口与 CI 入口得到同一套模块名。
"""

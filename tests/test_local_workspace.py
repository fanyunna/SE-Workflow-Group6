r"""跨解释器的工作区归属判断。

背景：服务是用本机 `Python38\python.exe` 启动的，而 `Path.is_relative_to`
是 3.9 才加的方法——建任务时一填工作区路径就弹
"'WindowsPath' object has no attribute 'is_relative_to'"。
`local_workspace.within` 用 3.6 就有的 `relative_to` 表达同一语义，
这里把边界情况钉住，免得改回去或者被 startswith 式的近似替换掉。
"""
import os
import unittest
from pathlib import Path

import local_workspace


class WithinTest(unittest.TestCase):
    def test_same_directory_is_within(self):
        self.assertTrue(local_workspace.within("/a/b", "/a/b"))

    def test_child_is_within(self):
        self.assertTrue(local_workspace.within("/a/b/c", "/a/b"))

    def test_parent_is_not_within_child(self):
        self.assertFalse(local_workspace.within("/a", "/a/b"))

    def test_sibling_sharing_prefix_is_not_within(self):
        # startswith("/a/b") 会把 /a/bc 判成子目录，这是最容易写错的一处：
        # 结果是把两个互不相关的任务判成「工作区重叠」，用户被挡在自己选的目录外。
        self.assertFalse(local_workspace.within("/a/bc", "/a/b"))
        self.assertFalse(local_workspace.within("C:/work/repo2", "C:/work/repo"))

    def test_outside_root_is_not_within(self):
        self.assertFalse(local_workspace.within("/other/x", "/a/b"))

    def test_case_insensitive_on_windows_drive(self):
        # Windows 上盘符大小写不该影响判断，`relative_to` 本来就按大小写不敏感比较。
        if os.name != "nt":
            self.skipTest("大小写不敏感只对 Windows 路径有意义")
        self.assertTrue(local_workspace.within("C:/Work/Repo", "c:/work"))

    def test_file_path_rejects_traversal(self):
        # 同一套判断也守着文件路径：挡住 `../` 跳出工作区。
        with self.assertRaises(ValueError):
            local_workspace.file_path(Path("/a/b"), "x/../../etc/passwd")

    def test_file_path_allows_public_dotfiles(self):
        root = Path("/a/b")
        self.assertEqual(local_workspace.file_path(root, ".env.example"), root / ".env.example")
        self.assertEqual(local_workspace.file_path(root, "deploy/.gitignore"), root / "deploy" / ".gitignore")

    def test_file_path_still_rejects_private_or_hidden_paths(self):
        root = Path("/a/b")
        for name in (".env", ".git/config", ".ssh/id_rsa", "deploy/.env.local", "x/.hidden/y.txt"):
            with self.assertRaises(ValueError, msg=name):
                local_workspace.file_path(root, name)

    def test_publishable_dotfiles_are_allowed(self):
        # 本地成品脚手架自带 .gitignore，写回时不能把它当非法隐藏文件挡掉。
        self.assertEqual(
            local_workspace.file_path(Path("/a/b"), ".gitignore"),
            Path("/a/b/.gitignore"),
        )
        self.assertEqual(
            local_workspace.file_path(Path("/a/b"), ".env.example"),
            Path("/a/b/.env.example"),
        )

    def test_other_dotfiles_are_still_rejected(self):
        for name in (".env", ".git/config", ".github/workflows/ci.yml"):
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    local_workspace.file_path(Path("/a/b"), name)

if __name__ == "__main__":
    unittest.main()

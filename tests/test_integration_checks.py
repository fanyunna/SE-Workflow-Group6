"""平台自证：http_endpoint / persistence 探针与发布清单声明。"""
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import integration_checks
import sandbox_deploy


class Handler(BaseHTTPRequestHandler):
    state = {"orders": []}

    def log_message(self, *args):
        pass

    def _send(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(length) or b"{}")
        self.state["orders"].append(data)
        self._send(201, {"ok": True})

    def do_GET(self):
        self._send(200, {"orders": self.state["orders"]})


class IntegrationChecksTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        Handler.state = {"orders": []}
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_validate_requires_persistence(self):
        with self.assertRaises(integration_checks.IntegrationError):
            integration_checks.validate_integration({}, requires_persistence=True)
        result = integration_checks.validate_integration({
            "http_endpoint": [{"path": "/api/menu", "status": 200}],
            "persistence": {"write": {"method": "POST", "path": "/api/orders", "body": {"id": 1}},
                            "read": {"path": "/api/orders", "contains": "1"}},
        }, requires_persistence=True)
        self.assertEqual(len(result["http_endpoint"]), 1)
        self.assertEqual(result["persistence"]["write"]["method"], "POST")

    def test_http_endpoint_check(self):
        probe = {"method": "GET", "path": "/api/orders", "status": 200, "contains": "orders"}
        self.assertTrue(integration_checks.check_probe(self.base, probe)["ok"])
        bad = {**probe, "status": 404}
        self.assertFalse(integration_checks.check_probe(self.base, bad)["ok"])

    def test_persistence_requires_real_restart(self):
        manifest = integration_checks.validate_integration({
            "persistence": {"write": {"method": "POST", "path": "/api/orders", "status": 201, "body": {"id": 7}},
                            "read": {"path": "/api/orders", "contains": "7"}},
        })
        results = integration_checks.run(self.base, manifest)
        self.assertFalse(results[0]["ok"])
        self.assertIn("重启", results[0]["detail"])

    def test_release_manifest_accepts_services_and_integration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "server.py").write_text("print('hi')\n", encoding="utf-8")
            (root / "README.md").write_text("python server.py\n", encoding="utf-8")
            (root / "workflow-release.json").write_text(json.dumps({
                "services": [{"id": "api", "argv": ["python", "server.py"], "routes": ["/api/orders"]}],
                "path": "/",
                "first": {"steps": [{"action": "click", "selector": "#a"},
                                    {"action": "expect_text", "selector": "#b", "value": "ok"}],
                          "response": {"method": "POST", "path": "/api/orders", "status": 201}},
                "final": {"steps": [{"action": "click", "selector": "#a"},
                                    {"action": "expect_text", "selector": "#b", "value": "ok"}],
                          "response": {"method": "POST", "path": "/api/orders", "status": 201}},
                "integration": {"http_endpoint": [{"path": "/api/orders", "status": 200}]},
            }, ensure_ascii=False), encoding="utf-8")
            manifest = sandbox_deploy._release_manifest(root)
            self.assertEqual(manifest["services"][0]["id"], "api")
            self.assertEqual(manifest["integration"]["http_endpoint"][0]["path"], "/api/orders")


if __name__ == "__main__":
    unittest.main()

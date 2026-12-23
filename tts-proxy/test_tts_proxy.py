"""TTS 代理单测（v0.1.708 BUG-14）：鉴权、未配置、双入口共享核心。"""
import io
import json
import os
import unittest

os.environ["PROXY_SECRET"] = "test-secret"
os.environ.pop("DASHSCOPE_API_KEY", None)
os.environ.pop("VOLC_API_KEY", None)
os.environ.pop("VOLC_ACCESS_TOKEN", None)

import app
import index


class HandleRequestTest(unittest.TestCase):
    def test_wrong_secret_401(self):
        status, _, body = app.handle_request("GET", "/synthesize", {"voice": ["v"]}, "wrong", b"")
        self.assertEqual(status, 401)

    def test_missing_dashscope_key_500(self):
        status, _, body = app.handle_request(
            "GET", "/synthesize", {"voice": ["v"], "text": ["hi"]}, "test-secret", b"")
        self.assertEqual(status, 500)
        self.assertIn("DASHSCOPE_API_KEY", body.decode())

    def test_volcengine_path_exists_and_names_volc_key(self):
        # BUG-06：火山路径在共享核心里，未配 VOLC_API_KEY 时明示该变量
        status, _, body = app.handle_request(
            "GET", "/synthesize",
            {"voice": ["v"], "text": ["hi"], "provider": ["volcengine"]},
            "test-secret", b"")
        self.assertEqual(status, 500)
        self.assertIn("VOLC_API_KEY", body.decode())

    def test_unknown_path_404_and_bad_json_400(self):
        self.assertEqual(app.handle_request("GET", "/nope", {}, "test-secret", b"")[0], 404)
        self.assertEqual(app.handle_request("POST", "/clone", {}, "test-secret", b"not json")[0], 400)

    def test_no_secret_configured_503(self):
        old = app.PROXY_SECRET
        app.PROXY_SECRET = ""
        try:
            self.assertEqual(app.handle_request("GET", "/voice", {"voice": ["v"]}, "", b"")[0], 503)
        finally:
            app.PROXY_SECRET = old

    def test_wsgi_entry_delegates_to_shared_core(self):
        captured = {}

        def start_response(status, headers):
            captured["status"] = status

        body = json.dumps({"provider": "volcengine", "audio": "data:audio/wav;base64,AA=="}).encode()
        environ = {
            "REQUEST_METHOD": "POST", "PATH_INFO": "/clone", "QUERY_STRING": "",
            "CONTENT_LENGTH": str(len(body)), "wsgi.input": io.BytesIO(body),
            "HTTP_X_PROXY_SECRET": "test-secret", "HTTP_ORIGIN": "tauri://localhost",
        }
        out = b"".join(index.handler(environ, start_response))
        self.assertTrue(captured["status"].startswith("500"))
        self.assertIn("VOLC_API_KEY", out.decode())


if __name__ == "__main__":
    unittest.main()

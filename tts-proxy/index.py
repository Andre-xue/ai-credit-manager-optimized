"""
AI 魔方 · 声音克隆 TTS 代理（阿里云函数计算 FC · 内置运行时 WSGI 入口）

v0.1.708（DUP-02/BUG-06）：业务逻辑与 app.py 合并为一份共享核心
（app.handle_request，含百炼 + 火山两条路径），本文件只做 WSGI 协议适配。
部署内置运行时时需同时上传 app.py 与 index.py 两个文件，入口 index.handler。
环境变量与 app.py 完全一致，见 app.py 头部与 README。
"""

from http import HTTPStatus
from urllib.parse import parse_qs

from app import handle_request, _cors_origin


def handler(environ, start_response):
    """函数计算 HTTP 函数入口（WSGI 风格）。"""
    method = environ.get("REQUEST_METHOD", "GET").upper()
    path = environ.get("PATH_INFO", "/") or "/"
    query = parse_qs(environ.get("QUERY_STRING", ""))
    try:
        length = int(environ.get("CONTENT_LENGTH") or 0)
    except ValueError:
        length = 0
    raw = environ["wsgi.input"].read(length) if length else b""

    status, ctype, body = handle_request(
        method, path, query, environ.get("HTTP_X_PROXY_SECRET", ""), raw)
    headers = [
        ("Access-Control-Allow-Origin", _cors_origin(environ.get("HTTP_ORIGIN", ""))),
        ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ("Access-Control-Allow-Headers", "Content-Type, X-Proxy-Secret"),
        ("Content-Type", ctype),
        ("Content-Length", str(len(body))),
    ]
    start_response("%d %s" % (status, HTTPStatus(status).phrase), headers)
    return [body]

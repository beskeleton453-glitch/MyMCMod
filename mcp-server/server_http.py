#!/usr/bin/env python3
"""Streamable HTTP MCP Server for Nexus AI Studio (zero external dependencies).

Runs on http://127.0.0.1:44755/mcp with Bearer token authentication, matching the
Cursor / Windsurf / Cline / Custom Connector HTTP MCP configuration style.
"""

import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server as core  # reuse list_files, read_file, write_file, create_video_project, check_python

HOST = os.environ.get("NEXUS_MCP_HOST", "127.0.0.1")
PORT = int(os.environ.get("NEXUS_MCP_PORT", "44755"))
TOKEN = os.environ.get("NEXUS_MCP_TOKEN", "") or ("nx_" + secrets.token_urlsafe(30))


class MCPHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.end_headers()

    def _authorized(self) -> bool:
        auth = self.headers.get("Authorization", "")
        if auth == f"Bearer {TOKEN}":
            return True
        if self.path.startswith(f"/api/mcp/{TOKEN}"):
            return True
        return False

    def do_GET(self):
        if self.path == "/health":
            return self._send_json(200, {"status": "online", "service": "nexus-studio-mcp"})
        return self._send_json(404, {"error": "Use POST /mcp with Bearer token"})

    def do_POST(self):
        if not (self.path.rstrip("/") == "/mcp" or self.path.startswith("/api/mcp/")):
            return self._send_json(404, {"error": "Not found"})
        if not self._authorized():
            return self._send_json(401, {"error": "Unauthorized: invalid Bearer token or Connect Code"})

        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8") if length else "{}"
        try:
            req = json.loads(body)
        except json.JSONDecodeError as exc:
            return self._send_json(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}})

        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "initialize":
            return self._send_json(200, {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "nexus-studio-http", "version": "2.0.0"},
                },
            })
        if method == "tools/list":
            return self._send_json(200, {"jsonrpc": "2.0", "id": req_id, "result": {"tools": core.TOOLS}})
        if method == "tools/call":
            try:
                data = core.call_tool(params.get("name", ""), params.get("arguments") or {})
                return self._send_json(200, {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {"content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, indent=2)}]},
                })
            except Exception as exc:
                return self._send_json(200, {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {"isError": True, "content": [{"type": "text", "text": f"Error: {exc}"}]},
                })
        return self._send_json(200, {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}})


if __name__ == "__main__":
    print(f"Nexus Studio HTTP MCP running at http://{HOST}:{PORT}/mcp")
    print(f"Bearer Connect Code: {TOKEN}")
    HTTPServer((HOST, PORT), MCPHandler).serve_forever()

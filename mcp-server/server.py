#!/usr/bin/env python3
"""Minimal zero-dependency MCP Server (JSON-RPC 2.0 over stdio) for Nexus AI Studio.

Works on PC (Windows/macOS/Linux) and Android Termux with Python 3.8+.
Provides safe workspace file tools and video storyboard creation for AI agents
such as Claude Desktop, Cursor, Cline, or any MCP-compatible client.
"""

import json
import os
import py_compile
import sys
from pathlib import Path

WORKSPACE_ROOT = Path(os.environ.get("NEXUS_WORKSPACE", ".")).resolve()

TOOLS = [
    {
        "name": "list_files",
        "description": "List files inside the project workspace.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "read_file",
        "description": "Read a UTF-8 text file inside the project workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string", "description": "Relative file path"}},
            "required": ["path"],
        },
    },
    {
        "name": "write_file",
        "description": "Create or overwrite a UTF-8 text file inside the project workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Relative file path"},
                "content": {"type": "string", "description": "File contents"},
            },
            "required": ["path", "content"],
        },
    },
    {
        "name": "create_video_project",
        "description": "Save a JSON video storyboard compatible with Nexus AI Studio.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "filename": {"type": "string", "description": "Output JSON name (e.g. video.json)"},
                "scenes": {
                    "type": "array",
                    "description": "List of scene objects with title, subtitle, duration, theme",
                    "items": {"type": "object"},
                },
            },
            "required": ["filename", "scenes"],
        },
    },
    {
        "name": "check_python",
        "description": "Verify syntax of a Python file without executing it.",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string", "description": "Relative Python file path"}},
            "required": ["path"],
        },
    },
]


def safe_path(rel_path: str) -> Path:
    target = (WORKSPACE_ROOT / rel_path).resolve()
    if WORKSPACE_ROOT not in target.parents and target != WORKSPACE_ROOT:
        raise ValueError(f"Path escapes workspace root: {rel_path}")
    return target


def call_tool(name: str, args: dict) -> dict:
    if name == "list_files":
        files = []
        for p in sorted(WORKSPACE_ROOT.rglob("*")):
            if p.is_file() and ".git" not in p.parts:
                files.append(str(p.relative_to(WORKSPACE_ROOT)))
        return {"files": files[:300]}

    if name == "read_file":
        target = safe_path(args["path"])
        return {"path": args["path"], "content": target.read_text(encoding="utf-8")}

    if name == "write_file":
        target = safe_path(args["path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(args["content"], encoding="utf-8")
        return {"ok": True, "path": args["path"], "bytes": len(args["content"].encode("utf-8"))}

    if name == "create_video_project":
        fname = args["filename"]
        if not fname.endswith(".json"):
            fname += ".json"
        target = safe_path(fname)
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = {"project": "nexus-ai-studio", "scenes": args["scenes"]}
        target.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"ok": True, "path": fname, "sceneCount": len(args["scenes"])}

    if name == "check_python":
        target = safe_path(args["path"])
        py_compile.compile(str(target), doraise=True)
        return {"ok": True, "path": args["path"], "status": "syntax_ok"}

    raise ValueError(f"Unknown tool: {name}")


def send(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def handle_request(req: dict) -> None:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method == "initialize":
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "nexus-ai-studio-mcp", "version": "1.0.0"},
            },
        })
        return

    if method == "notifications/initialized":
        return

    if method == "tools/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
        return

    if method == "tools/call":
        try:
            data = call_tool(params.get("name", ""), params.get("arguments") or {})
            send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, indent=2)}]
                },
            })
        except Exception as exc:
            send({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "isError": True,
                    "content": [{"type": "text", "text": f"Error: {exc}"}],
                },
            })
        return

    if req_id is not None:
        send({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        })


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            send({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}})
            continue
        handle_request(req)


if __name__ == "__main__":
    main()

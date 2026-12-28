/**
 * Nexus AI Studio — Full Autonomous MCP Server (Cloudflare Worker)
 * Supports MCP Streamable HTTP (JSON-RPC 2.0):
 *   - initialize, notifications/initialized, tools/list, tools/call
 *
 * Optional Worker Secret (in Cloudflare Settings -> Variables and Secrets):
 *   GITHUB_TOKEN       = ghp_... (for GitHub repos, atomic push, build status & trigger)
 *   NEXUS_CONNECT_CODE = nx_...  (defaults to your Studio Connect Code if not set)
 */
const DEFAULT_CONNECT_CODE = "nx_5VvfGm1bwCpNIfkJtdbtd8ZiK11sIwfAntxSKvMj";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

function mcpText(id, text, isError = false) {
  return jsonResp({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: String(text) }],
      ...(isError ? { isError: true } : {}),
    },
  });
}

function validateCode(filename, code) {
  const issues = [];
  const lower = (filename || "").toLowerCase();
  const text = String(code || "");

  if (lower.endsWith(".json")) {
    try {
      JSON.parse(text);
    } catch (e) {
      issues.push(`JSON syntax error: ${e.message}`);
    }
    if (/,\s*[\]}]/.test(text)) {
      issues.push("Trailing comma detected before } or ].");
    }
  }

  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
    if (/\t/.test(text)) issues.push("YAML contains TAB characters (use 2 spaces).");
    if (!/^name:/m.test(text)) issues.push("Missing 'name:' field in workflow YAML.");
    if (!/^on:/m.test(text)) issues.push("Missing 'on:' trigger in workflow YAML.");
    if (!/^jobs:/m.test(text)) issues.push("Missing 'jobs:' block in workflow YAML.");
    if (!/steps:/m.test(text)) issues.push("Missing 'steps:' list in workflow YAML.");
  }

  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".ts")) {
    const opens = (text.match(/\{/g) || []).length;
    const closes = (text.match(/\}/g) || []).length;
    if (opens !== closes) issues.push(`Brace mismatch: { (${opens}) vs } (${closes}).`);
    const pOpen = (text.match(/\(/g) || []).length;
    const pClose = (text.match(/\)/g) || []).length;
    if (pOpen !== pClose) issues.push(`Parenthesis mismatch: ( (${pOpen}) vs ) (${pClose}).`);
    if (/<\/script>/i.test(text)) {
      issues.push("Literal </script> inside JS string — escape as <\\/script>.");
    }
  }

  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    if (!/<\/html>/i.test(text)) issues.push("Missing closing </html> tag.");
    if (!/<\/body>/i.test(text) && /<body/i.test(text)) issues.push("Missing closing </body> tag.");
    const scOpen = (text.match(/<script\b/gi) || []).length;
    const scClose = (text.match(/<\/script>/gi) || []).length;
    if (scOpen !== scClose) issues.push(`Script tag mismatch: <script> (${scOpen}) vs </script> (${scClose}).`);
  }

  if (lower.endsWith(".xml")) {
    if (/<manifest\b/i.test(text) && !/<\/manifest>/i.test(text)) {
      issues.push("Missing closing </manifest> tag.");
    }
    if (/<resources\b/i.test(text) && !/<\/resources>/i.test(text)) {
      issues.push("Missing closing </resources> tag.");
    }
  }

  return {
    ok: issues.length === 0,
    filename,
    issue_count: issues.length,
    issues,
  };
}

function autoFixCode(filename, code) {
  let fixed = String(code || "");
  const changes = [];
  const lower = (filename || "").toLowerCase();

  if (lower.endsWith(".json")) {
    const noComma = fixed.replace(/,\s*([}\]])/g, "$1");
    if (noComma !== fixed) {
      fixed = noComma;
      changes.push("Removed trailing commas before } or ].");
    }
  }
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
    const noTabs = fixed.replace(/\t/g, "  ");
    if (noTabs !== fixed) {
      fixed = noTabs;
      changes.push("Converted TAB indentation to 2 spaces.");
    }
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    const escaped = fixed.replace(/<\/script>/gi, "<\\/script>");
    if (escaped !== fixed) {
      fixed = escaped;
      changes.push("Escaped literal </script> as <\\/script>.");
    }
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    if (/<body/i.test(fixed) && !/<\/body>/i.test(fixed)) {
      fixed += "\n</body>";
      changes.push("Added missing </body>.");
    }
    if (!/<\/html>/i.test(fixed)) {
      fixed += "\n</html>";
      changes.push("Added missing </html>.");
    }
  }

  return {
    changes,
    validation_after_fix: validateCode(filename, fixed),
    fixed_code: fixed,
  };
}

function ghHeaders(env, overrideToken) {
  const token = overrideToken || env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN chưa được cấu hình trong Worker Secrets (hoặc truyền tham số token).");
  return {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Nexus-MCP-Worker/2.0",
    "Content-Type": "application/json",
  };
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

const TOOLS = [
  {
    name: "ping",
    description: "Check Nexus MCP server health and available GitHub integration status.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "validate_code",
    description: "Test and statically validate HTML, JS, JSON, XML, or GitHub Actions YAML before pushing to avoid broken builds.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "File path or name, e.g. app/index.html or build-apk.yml" },
        code: { type: "string", description: "Source code content to validate" },
      },
      required: ["filename", "code"],
    },
  },
  {
    name: "auto_fix_code",
    description: "Automatically fix common minor syntax issues (trailing JSON commas, YAML tabs, unescaped </script>, missing closing HTML tags) and re-validate.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        code: { type: "string" },
      },
      required: ["filename", "code"],
    },
  },
  {
    name: "fetch_url_text",
    description: "Fetch a public HTTPS webpage or documentation URL and return clean readable text for researching APIs or build errors.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
  },
  {
    name: "github_list_repos",
    description: "List GitHub repositories accessible to the configured GITHUB_TOKEN.",
    inputSchema: {
      type: "object",
      properties: { token: { type: "string" } },
    },
  },
  {
    name: "github_list_files",
    description: "List files and folders inside a GitHub repository directory.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        path: { type: "string", description: "Optional subfolder path" },
        branch: { type: "string" },
        token: { type: "string" },
      },
      required: ["repo"],
    },
  },
  {
    name: "github_read_file",
    description: "Read full UTF-8 content of a file in a GitHub repository.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        path: { type: "string" },
        branch: { type: "string" },
        token: { type: "string" },
      },
      required: ["repo", "path"],
    },
  },
  {
    name: "github_push_atomic",
    description: "Push one or multiple files to a GitHub repository in ONE single atomic commit (so GitHub Actions only triggers 1 build).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        branch: { type: "string" },
        message: { type: "string" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
            },
            required: ["path", "content"],
          },
        },
        token: { type: "string" },
      },
      required: ["repo", "files"],
    },
  },
  {
    name: "github_get_build_status",
    description: "Fetch the latest GitHub Actions workflow runs and step-by-step pass/fail details to diagnose build failures.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        limit: { type: "number" },
        token: { type: "string" },
      },
      required: ["repo"],
    },
  },
  {
    name: "github_trigger_build",
    description: "Manually dispatch a GitHub Actions workflow (e.g. build-apk.yml).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        workflow: { type: "string", description: "Workflow filename, e.g. build-apk.yml" },
        branch: { type: "string" },
        token: { type: "string" },
      },
      required: ["repo", "workflow"],
    },
  },
];

async function runTool(name, args, env) {
  if (name === "ping") {
    return JSON.stringify({
      ok: true,
      service: "nexus-studio-mcp",
      version: "2.0.0",
      github_token_configured: Boolean(env.GITHUB_TOKEN),
      tools_count: TOOLS.length,
    }, null, 2);
  }

  if (name === "validate_code") {
    return JSON.stringify(validateCode(args.filename, args.code), null, 2);
  }

  if (name === "auto_fix_code") {
    return JSON.stringify(autoFixCode(args.filename, args.code), null, 2);
  }

  if (name === "fetch_url_text") {
    const target = String(args.url || "");
    if (!target.startsWith("https://")) throw new Error("Chỉ hỗ trợ URL bắt đầu bằng https://");
    const r = await fetch(target, { headers: { "User-Agent": "Nexus-MCP-Worker/2.0" } });
    const raw = await r.text();
    const clean = raw
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 12000);
    return `HTTP ${r.status}\n\n${clean}`;
  }

  if (name === "github_list_repos") {
    const r = await fetch("https://api.github.com/user/repos?per_page=50&sort=updated", {
      headers: ghHeaders(env, args.token),
    });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const repos = await r.json();
    return JSON.stringify(repos.map(x => ({
      full_name: x.full_name,
      default_branch: x.default_branch,
      private: x.private,
      updated_at: x.updated_at,
    })), null, 2);
  }

  if (name === "github_list_files") {
    const ref = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : "";
    const p = (args.path || "").replace(/^\/+/, "");
    const r = await fetch(`https://api.github.com/repos/${args.repo}/contents/${p}${ref}`, {
      headers: ghHeaders(env, args.token),
    });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const data = await r.json();
    const arr = Array.isArray(data) ? data : [data];
    return JSON.stringify(arr.map(x => ({ name: x.name, path: x.path, type: x.type, size: x.size })), null, 2);
  }

  if (name === "github_read_file") {
    const ref = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : "";
    const r = await fetch(`https://api.github.com/repos/${args.repo}/contents/${args.path.replace(/^\/+/, "")}${ref}`, {
      headers: ghHeaders(env, args.token),
    });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const data = await r.json();
    return fromBase64Utf8(data.content || "");
  }

  if (name === "github_push_atomic") {
    const h = ghHeaders(env, args.token);
    const branch = args.branch || "main";
    const api = `https://api.github.com/repos/${args.repo}`;
    const refRes = await fetch(`${api}/git/ref/heads/${branch}`, { headers: h });
    if (!refRes.ok) throw new Error(`Cannot read branch ${branch}: HTTP ${refRes.status}`);
    const headSha = (await refRes.json()).object.sha;

    const cRes = await fetch(`${api}/git/commits/${headSha}`, { headers: h });
    if (!cRes.ok) throw new Error(`Cannot read head commit: HTTP ${cRes.status}`);
    const baseTree = (await cRes.json()).tree.sha;

    const tree = [];
    const validations = [];
    for (const f of args.files || []) {
      const check = validateCode(f.path, f.content);
      validations.push(check);
      const bRes = await fetch(`${api}/git/blobs`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ content: toBase64Utf8(f.content), encoding: "base64" }),
      });
      if (!bRes.ok) throw new Error(`Blob upload failed for ${f.path}: HTTP ${bRes.status}`);
      tree.push({ path: f.path.replace(/^\/+/, ""), mode: "100644", type: "blob", sha: (await bRes.json()).sha });
    }

    const tRes = await fetch(`${api}/git/trees`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ base_tree: baseTree, tree }),
    });
    if (!tRes.ok) throw new Error(`Tree create failed: HTTP ${tRes.status}`);
    const newTreeSha = (await tRes.json()).sha;

    const ncRes = await fetch(`${api}/git/commits`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        message: args.message || `Atomic update ${tree.length} file(s) via Nexus MCP`,
        tree: newTreeSha,
        parents: [headSha],
      }),
    });
    if (!ncRes.ok) throw new Error(`Commit failed: HTTP ${ncRes.status}`);
    const newCommitSha = (await ncRes.json()).sha;

    const pRes = await fetch(`${api}/git/refs/heads/${branch}`, {
      method: "PATCH",
      headers: h,
      body: JSON.stringify({ sha: newCommitSha }),
    });
    if (!pRes.ok) throw new Error(`Ref update failed: HTTP ${pRes.status}`);

    return JSON.stringify({
      ok: true,
      commit: newCommitSha,
      files_pushed: tree.length,
      branch,
      pre_push_validations: validations,
    }, null, 2);
  }

  if (name === "github_get_build_status") {
    const h = ghHeaders(env, args.token);
    const limit = Math.min(Number(args.limit) || 5, 10);
    const r = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs?per_page=${limit}`, { headers: h });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const data = await r.json();
    const out = [];
    for (const run of (data.workflow_runs || []).slice(0, limit)) {
      const jr = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${run.id}/jobs`, { headers: h });
      let failedSteps = [];
      if (jr.ok) {
        const jData = await jr.json();
        for (const j of (jData.jobs || [])) {
          for (const st of (j.steps || [])) {
            if (st.conclusion === "failure") failedSteps.push(`${j.name} -> ${st.name}`);
          }
        }
      }
      out.push({
        id: run.id,
        name: run.name,
        run_number: run.run_number,
        status: run.status,
        conclusion: run.conclusion,
        branch: run.head_branch,
        url: run.html_url,
        failed_steps: failedSteps,
      });
    }
    return JSON.stringify(out, null, 2);
  }

  if (name === "github_trigger_build") {
    const h = ghHeaders(env, args.token);
    const r = await fetch(`https://api.github.com/repos/${args.repo}/actions/workflows/${args.workflow}/dispatches`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ ref: args.branch || "main" }),
    });
    if (r.status === 204) return JSON.stringify({ ok: true, triggered: args.workflow, branch: args.branch || "main" });
    throw new Error(`Trigger failed HTTP ${r.status}: ${await r.text()}`);
  }

  throw new Error(`Unknown tool: ${name}`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const prefix = "/api/mcp/";
    if (!url.pathname.startsWith(prefix)) {
      return jsonResp({ ok: true, service: "nexus-studio-mcp", version: "2.0.0", tools: TOOLS.length });
    }

    const token = url.pathname.slice(prefix.length).trim();
    const expected = env.NEXUS_CONNECT_CODE || DEFAULT_CONNECT_CODE;
    if (token !== expected) {
      return jsonResp({ error: "Invalid Connect Code" }, 401);
    }

    if (request.method === "GET") {
      return jsonResp({ ok: true, protocol: "mcp", server: "nexus-studio-mcp", version: "2.0.0", tools: TOOLS.map(t => t.name) });
    }

    let body = {};
    try { body = await request.json(); } catch (_) { return jsonResp({ error: "Invalid JSON" }, 400); }
    const id = body.id ?? null;
    const method = body.method || "";
    const params = body.params || {};

    if (method === "notifications/initialized") {
      return new Response(null, { status: 202, headers: CORS });
    }
    if (method === "initialize") {
      return jsonResp({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "nexus-studio-mcp", version: "2.0.0" },
        },
      });
    }
    if (method === "tools/list") {
      return jsonResp({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    }
    if (method === "tools/call") {
      try {
        const resultText = await runTool(params.name, params.arguments || {}, env);
        return mcpText(id, resultText, false);
      } catch (err) {
        return mcpText(id, `Tool error (${params.name}): ${err.message}`, true);
      }
    }

    return jsonResp({ jsonrpc: "2.0", id, result: {} });
  },
};

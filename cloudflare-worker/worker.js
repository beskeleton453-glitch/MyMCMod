/**
 * Nexus AI Studio — AI File & APK Editor MCP Server v5.2 (Cloudflare Worker)
 * 71 real tools (incl. Surgical In-Place Patch & Anti-Shrink/Syntax Guards) (incl. Offset Finder, Binary Inspector, Android NDK/.so Project & ABI Manager) for inspecting, dissecting, searching content, reading lines,
 * surgical editing, adding/deleting/renaming/copying, JSON/XML/Properties/Smali/Hex patching,
 * full remake & repackaging, patch queue management, and GitHub Actions build/log automation.
 *
 * Uses existing GITHUB_TOKEN + auto-created private repo `nexus-workspace` (zero extra KV setup).
 */
const VERSION = "5.4.0";
const DEFAULT_CONNECT_CODE = "nx_5VvfGm1bwCpNIfkJtdbtd8ZiK11sIwfAntxSKvMj";
const DEFAULT_WORKSPACE_REPO_NAME = "nexus-workspace";
const DEFAULT_STUDIO_REPO_KEYWORD = "mymcmod";

// Isolate-level RAM cache to eliminate redundant GitHub /user & /repos round-trips on every poll
const __wsCache = new Map();
const __sessionHashCache = new Map();
function computeFastHash(str) {
  let h = 2166136261 >>> 0;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16);
}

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

function ghHeaders(env, overrideToken) {
  const token = overrideToken || env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN chưa được cấu hình trong Cloudflare Worker Secrets (repo + workflow).");
  return {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "Nexus-MCP-Worker/5.0",
    "Content-Type": "application/json",
  };
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function safeEntryKey(p) {
  return String(p || "").replace(/^\/+/, "").replace(/\.\./g, "_");
}

function isProtectedStudioRepo(repo, env) {
  const configured = (env.STUDIO_REPO || "").trim().toLowerCase();
  const r = String(repo || "").trim().toLowerCase();
  return (configured && r === configured) || r.endsWith("/" + DEFAULT_STUDIO_REPO_KEYWORD);
}

// ---------- Validation & Auto-fix ----------
function validateCode(filename, code) {
  const issues = [];
  const lower = (filename || "").toLowerCase();
  const text = String(code || "");

  if (lower.endsWith(".json") || lower.endsWith(".mcmeta")) {
    try { JSON.parse(text); } catch (e) { issues.push(`JSON syntax error: ${e.message}`); }
    if (/,\s*[\]}]/.test(text)) issues.push("Trailing comma before } or ].");
  }
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
    if (/\t/.test(text)) issues.push("YAML contains TAB characters (use 2 spaces).");
    if (!/^name:/m.test(text)) issues.push("Missing 'name:' field.");
    if (lower.includes(".github/workflows/")) {
      if (!/^on:/m.test(text)) issues.push("Missing 'on:' trigger.");
      if (!/^jobs:/m.test(text)) issues.push("Missing 'jobs:' block.");
      if (!/steps:/m.test(text)) issues.push("Missing 'steps:' list.");
    }
  }
  if (/\.(js|mjs|ts|java|kt)$/.test(lower)) {
    const opens = (text.match(/\{/g) || []).length, closes = (text.match(/\}/g) || []).length;
    if (opens !== closes) issues.push(`Brace mismatch: { (${opens}) vs } (${closes}).`);
    const pOpen = (text.match(/\(/g) || []).length, pClose = (text.match(/\)/g) || []).length;
    if (pOpen !== pClose) issues.push(`Parenthesis mismatch: ( (${pOpen}) vs ) (${pClose}).`);
    if (lower.endsWith(".js") && /<\/script>/i.test(text)) issues.push("Literal </script> inside JS string — escape as <\\/script>.");
  }
  if (/\.(html|htm)$/.test(lower)) {
    if (!/<\/html>/i.test(text)) issues.push("Missing </html>.");
    if (/<body/i.test(text) && !/<\/body>/i.test(text)) issues.push("Missing </body>.");
    const scOpen = (text.match(/<script\b/gi) || []).length, scClose = (text.match(/<\/script>/gi) || []).length;
    if (scOpen !== scClose) issues.push(`Script tag mismatch: ${scOpen} vs ${scClose}.`);
  }
  if (lower.endsWith(".xml")) {
    if (/<manifest\b/i.test(text) && !/<\/manifest>/i.test(text)) issues.push("Missing </manifest>.");
    if (/<resources\b/i.test(text) && !/<\/resources>/i.test(text)) issues.push("Missing </resources>.");
  }
  return { ok: issues.length === 0, filename, issue_count: issues.length, issues };
}

function autoFixCode(filename, code) {
  let fixed = String(code || "");
  const changes = [];
  const lower = (filename || "").toLowerCase();
  if (lower.endsWith(".json")) {
    const nc = fixed.replace(/,\s*([}\]])/g, "$1");
    if (nc !== fixed) { fixed = nc; changes.push("Removed trailing commas."); }
  }
  if (/\.(yml|yaml)$/.test(lower)) {
    const nt = fixed.replace(/\t/g, "  ");
    if (nt !== fixed) { fixed = nt; changes.push("Converted TABs to 2 spaces."); }
  }
  if (/\.(js|mjs)$/.test(lower)) {
    const es = fixed.replace(/<\/script>/gi, "<\\/script>");
    if (es !== fixed) { fixed = es; changes.push("Escaped </script>."); }
  }
  if (/\.(html|htm)$/.test(lower)) {
    if (/<body/i.test(fixed) && !/<\/body>/i.test(fixed)) { fixed += "\n</body>"; changes.push("Added </body>."); }
    if (!/<\/html>/i.test(fixed)) { fixed += "\n</html>"; changes.push("Added </html>."); }
  }
  return { changes, validation_after_fix: validateCode(filename, fixed), fixed_code: fixed };
}

// ---------- GitHub Helpers & Workspace Relay ----------
async function getGhUser(env, tok) {
  const r = await fetch("https://api.github.com/user", { headers: ghHeaders(env, tok) });
  if (!r.ok) throw new Error(`GitHub /user HTTP ${r.status}: ${await r.text()}`);
  return await r.json();
}

async function ensureWorkspaceRepo(env, tok) {
  const wsName = env.WORKSPACE_REPO || DEFAULT_WORKSPACE_REPO_NAME;
  if (wsName.includes("/")) return wsName;
  const cacheKey = `${(tok || env.GITHUB_TOKEN || "").slice(-8)}:${wsName}`;
  const cached = __wsCache.get(cacheKey);
  if (cached) return cached;
  const h = ghHeaders(env, tok);
  const user = await getGhUser(env, tok);
  const full = `${user.login}/${wsName}`;
  const check = await fetch(`https://api.github.com/repos/${full}`, { headers: h });
  if (check.ok) { __wsCache.set(cacheKey, full); return full; }
  const create = await fetch("https://api.github.com/user/repos", {
    method: "POST",
    headers: h,
    body: JSON.stringify({
      name: wsName,
      description: "Nexus AI Studio <-> MCP Worker live file editor & patch relay",
      private: true,
      auto_init: true,
    }),
  });
  if (!create.ok) throw new Error(`Cannot create workspace repo ${full}: HTTP ${create.status} ${await create.text()}`);
  return full;
}

async function ghGetTextFile(repo, path, env, branch = "main", tok) {
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path.replace(/^\/+/, "")}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders(env, tok) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Read ${path} HTTP ${r.status}: ${await r.text()}`);
  const data = await r.json();
  return data.content ? fromBase64Utf8(data.content) : null;
}

async function ghGetJsonFile(repo, path, env, branch = "main", tok) {
  const txt = await ghGetTextFile(repo, path, env, branch, tok);
  if (txt === null) return null;
  return { data: JSON.parse(txt) };
}

async function ghPutFilesAtomic(repo, files, message, env, branch = "main", tok, deletePaths = []) {
  const h = ghHeaders(env, tok);
  const api = `https://api.github.com/repos/${repo}`;
  const refRes = await fetch(`${api}/git/ref/heads/${branch}`, { headers: h });
  if (!refRes.ok) throw new Error(`Cannot read branch ${branch} in ${repo}: HTTP ${refRes.status}`);
  const headSha = (await refRes.json()).object.sha;

  const cRes = await fetch(`${api}/git/commits/${headSha}`, { headers: h });
  if (!cRes.ok) throw new Error(`Cannot read head commit: HTTP ${cRes.status}`);
  const baseTree = (await cRes.json()).tree.sha;

  const cleanFiles = (files || []).filter(f => String(f.path || "").replace(/^\/+/, ""));
  const validations = cleanFiles.filter(f => f.encoding !== "base64").map(f => validateCode(String(f.path).replace(/^\/+/, ""), f.content));

  const tree = [];
  const CONCURRENCY = 8;
  for (let i = 0; i < cleanFiles.length; i += CONCURRENCY) {
    const chunk = cleanFiles.slice(i, i + CONCURRENCY);
    const res = await Promise.all(chunk.map(async f => {
      const cleanPath = String(f.path).replace(/^\/+/, "");
      const isB64 = f.encoding === "base64";
      const bRes = await fetch(`${api}/git/blobs`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          content: isB64 ? String(f.content || "").replace(/\s+/g, "") : toBase64Utf8(f.content),
          encoding: "base64",
        }),
      });
      if (!bRes.ok) throw new Error(`Blob upload failed for ${cleanPath}: HTTP ${bRes.status}`);
      return { path: cleanPath, mode: "100644", type: "blob", sha: (await bRes.json()).sha };
    }));
    tree.push(...res);
  }
  for (const dp of (deletePaths || [])) {
    const clean = String(dp || "").replace(/^\/+/, "");
    if (clean) tree.push({ path: clean, mode: "100644", type: "blob", sha: null });
  }
  if (!tree.length) return { ok: true, commit: headSha, files_pushed: 0, branch, pre_push_validations: [] };

  const tRes = await fetch(`${api}/git/trees`, { method: "POST", headers: h, body: JSON.stringify({ base_tree: baseTree, tree }) });
  if (!tRes.ok) throw new Error(`Tree create failed: HTTP ${tRes.status}`);
  const newTreeSha = (await tRes.json()).sha;

  const ncRes = await fetch(`${api}/git/commits`, {
    method: "POST",
    headers: h,
    body: JSON.stringify({ message: message || `Atomic update ${tree.length} file(s) via Nexus MCP v4`, tree: newTreeSha, parents: [headSha] }),
  });
  if (!ncRes.ok) throw new Error(`Commit failed: HTTP ${ncRes.status}`);
  const newCommitSha = (await ncRes.json()).sha;

  const pRes = await fetch(`${api}/git/refs/heads/${branch}`, { method: "PATCH", headers: h, body: JSON.stringify({ sha: newCommitSha }) });
  if (!pRes.ok) throw new Error(`Ref update failed: HTTP ${pRes.status}`);

  return { ok: true, commit: newCommitSha, files_pushed: cleanFiles.length, files_deleted: (deletePaths || []).length, branch, pre_push_validations: validations };
}

async function appendPatches(env, patches, summary) {
  const ws = await ensureWorkspaceRepo(env);
  const existing = await ghGetJsonFile(ws, "patches.json", env);
  const list = Array.isArray(existing?.data?.patches) ? existing.data.patches : [];
  const batchId = `p_${Date.now()}`;
  const added = patches.map((pt, i) => ({
    id: `${batchId}_${i}`,
    path: safeEntryKey(pt.path),
    action: pt.action || "replace",
    new_path: pt.new_path ? safeEntryKey(pt.new_path) : undefined,
    encoding: pt.encoding || "utf8",
    content: pt.content ?? "",
    find: pt.find !== undefined ? String(pt.find) : undefined,
    replace_all: pt.replace_all !== undefined ? Boolean(pt.replace_all) : undefined,
    flags: pt.flags || undefined,
    start_line: pt.start_line !== undefined ? Number(pt.start_line) : undefined,
    end_line: pt.end_line !== undefined ? Number(pt.end_line) : undefined,
    allow_shrink: pt.allow_shrink === true ? true : undefined,
    summary: summary || pt.summary || "",
    createdAt: new Date().toISOString(),
  }));
  const merged = [...list, ...added];
  await ghPutFilesAtomic(ws, [{ path: "patches.json", content: JSON.stringify({ patches: merged, updatedAt: new Date().toISOString() }, null, 2) }], `Queue ${added.length} patch(es): ${summary || "AI edit"}`, env);
  return { ws, added, total: merged.length };
}

// ---------- v5.0 Universal File Dissect / Edit / Chain Helpers ----------
function bytesToBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function escapeRegExp(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildLineDiff(original, modified, maxLines = 160) {
  const a = String(original ?? "").split(/\r?\n/);
  const b = String(modified ?? "").split(/\r?\n/);
  const diffs = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n && diffs.length < maxLines; i++) {
    if (a[i] !== b[i]) {
      if (a[i] !== undefined) diffs.push(`- L${i + 1}: ${a[i]}`);
      if (b[i] !== undefined) diffs.push(`+ L${i + 1}: ${b[i]}`);
    }
  }
  return diffs;
}

function parseHexBytes(hexStr) {
  const clean = String(hexStr || "").replace(/0x/gi, "").replace(/[^0-9a-fA-F]/g, "");
  if (!clean || clean.length % 2 !== 0) throw new Error("Chuỗi hex không hợp lệ (cần số ký tự chẵn, ví dụ: 'DE AD BE EF').");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function formatHexDump(bytes, offset = 0, length = 256) {
  const start = Math.max(0, Math.min(Number(offset) || 0, bytes.length));
  const end = Math.min(bytes.length, start + Math.max(16, Math.min(Number(length) || 256, 2048)));
  const lines = [];
  for (let i = start; i < end; i += 16) {
    const slice = bytes.subarray(i, Math.min(i + 16, end));
    const addr = i.toString(16).padStart(8, "0");
    const hexPart = [...slice].map(b => b.toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
    const ascii = [...slice].map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : ".").join("");
    lines.push(`${addr}  ${hexPart}  |${ascii}|`);
  }
  return { start, end, total_bytes: bytes.length, lines };
}

function findBytePattern(haystack, needle, fromIndex = 0) {
  if (!needle.length || needle.length > haystack.length) return -1;
  outer: for (let i = Math.max(0, fromIndex); i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

async function listSyncedFiles(ws, env) {
  const h = ghHeaders(env);
  const r = await fetch(`https://api.github.com/repos/${ws}/git/trees/main?recursive=1`, { headers: h });
  if (!r.ok) return [];
  const data = await r.json();
  return (data.tree || [])
    .filter(t => t.type === "blob" && String(t.path).startsWith("files/"))
    .map(t => ({ path: String(t.path).slice("files/".length), size: t.size || 0 }));
}

async function getLatestEntryContent(ws, rawPath, env, usePatches = true) {
  const p = safeEntryKey(rawPath);
  if (usePatches) {
    const patchDoc = await ghGetJsonFile(ws, "patches.json", env);
    const list = Array.isArray(patchDoc?.data?.patches) ? patchDoc.data.patches : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const pt = list[i];
      if (safeEntryKey(pt.path) === p) {
        if (pt.action === "delete") return { path: p, content: null, deleted: true, encoding: "utf8", source: "pending_patch_delete" };
        if (pt.action === "replace" || pt.action === "add") {
          return { path: p, content: String(pt.content ?? ""), deleted: false, encoding: pt.encoding || "utf8", source: "pending_patch" };
        }
      }
      if (pt.action === "rename" && safeEntryKey(pt.new_path) === p) {
        const orig = await getLatestEntryContent(ws, pt.path, env, false);
        return { ...orig, path: p, source: "pending_patch_rename" };
      }
    }
  }
  const cached = await ghGetTextFile(ws, `files/${p}`, env);
  if (cached === null) return { path: p, content: null, deleted: false, encoding: "utf8", source: "missing" };
  return { path: p, content: cached, deleted: false, encoding: "utf8", source: "synced_cache" };
}

function dissectSmaliText(text) {
  const lines = String(text || "").split(/\r?\n/);
  const cls = (text.match(/^\.class\s+(.+)$/m) || [])[1] || null;
  const sup = (text.match(/^\.super\s+(.+)$/m) || [])[1] || null;
  const ifaces = [...text.matchAll(/^\.implements\s+(.+)$/gm)].map(m => m[1].trim());
  const fields = [...text.matchAll(/^\.field\s+(.+)$/gm)].map(m => m[1].trim());
  const methods = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (ln.startsWith(".method ")) {
      cur = { signature: ln.slice(8).trim(), start_line: i + 1, end_line: null, invokes: [], strings: [], returns: [] };
    } else if (ln === ".end method" && cur) {
      cur.end_line = i + 1;
      cur.line_count = cur.end_line - cur.start_line + 1;
      methods.push(cur);
      cur = null;
    } else if (cur) {
      if (ln.startsWith("invoke-")) {
        const call = (ln.match(/(L[^;]+;->[^\s]+)/) || [])[1];
        if (call && cur.invokes.length < 30) cur.invokes.push(call);
      } else if (ln.startsWith("const-string")) {
        const sm = ln.match(/"((?:\\.|[^"\\])*)"/);
        if (sm && cur.strings.length < 20) cur.strings.push(sm[1]);
      } else if (ln.startsWith("return")) {
        cur.returns.push(ln);
      }
    }
  }
  const suspicious = methods.filter(m => /key|license|valid|auth|check|vip|pro|premium|login|verify|isdebug|root|ssl|billing|ads/i.test(m.signature)).map(m => m.signature);
  return { class: cls, super: sup, interfaces: ifaces, field_count: fields.length, fields: fields.slice(0, 80), method_count: methods.length, methods: methods.slice(0, 100), interesting_methods: suspicious };
}

function dissectCodeOrText(path, text) {
  const lower = String(path || "").toLowerCase();
  const s = String(text || "");
  const lines = s.split(/\r?\n/);
  const base = {
    path,
    bytes: new TextEncoder().encode(s).length,
    lines: lines.length,
    urls: [...new Set((s.match(/https?:\/\/[^\s"'<>)\]}]+/gi) || []))].slice(0, 60),
    ips: [...new Set((s.match(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g) || []))].slice(0, 30),
    permissions: [...new Set((s.match(/android\.permission\.[A-Z0-9_]+/g) || []))],
    package_refs: [...new Set((s.match(/\b(?:com|org|net|io|app)\.[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+/g) || []))].slice(0, 40),
  };
  if (lower.endsWith(".smali")) {
    return { ...base, type: "smali", smali: dissectSmaliText(s) };
  }
  if (lower.endsWith(".json") || lower.endsWith(".mcmeta")) {
    let parsed = null, err = null;
    try { parsed = JSON.parse(s); } catch (e) { err = e.message; }
    return {
      ...base,
      type: "json",
      valid_json: !err,
      json_error: err,
      root_type: Array.isArray(parsed) ? "array" : typeof parsed,
      top_keys: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).slice(0, 80) : [],
      array_length: Array.isArray(parsed) ? parsed.length : undefined,
    };
  }
  if (lower.endsWith(".xml")) {
    const tags = [...new Set([...s.matchAll(/<([a-zA-Z][\w:.-]*)/g)].map(m => m[1]))].slice(0, 50);
    const activities = [...s.matchAll(/<activity[^>]*android:name="([^"]+)"/g)].map(m => m[1]);
    const services = [...s.matchAll(/<service[^>]*android:name="([^"]+)"/g)].map(m => m[1]);
    const receivers = [...s.matchAll(/<receiver[^>]*android:name="([^"]+)"/g)].map(m => m[1]);
    const providers = [...s.matchAll(/<provider[^>]*android:name="([^"]+)"/g)].map(m => m[1]);
    const pkg = (s.match(/package="([^"]+)"/) || [])[1] || null;
    return { ...base, type: "xml", package: pkg, tags, activities, services, receivers, providers };
  }
  if (/\.(java|kt|js|mjs|ts|tsx|jsx|py|c|cpp|h|cs|go|rs)$/.test(lower)) {
    const imports = [...new Set([...s.matchAll(/^\s*(?:import|from|using|#include|require\s*\()\s+[^;\n]+/gm)].map(m => m[0].trim()))].slice(0, 60);
    const classes = [...new Set([...s.matchAll(/(?:class|interface|enum|struct)\s+([A-Za-z_]\w*)/g)].map(m => m[1]))].slice(0, 60);
    const functions = [...new Set([...s.matchAll(/(?:function\s+([A-Za-z_]\w*)|def\s+([A-Za-z_]\w*)|fun\s+([A-Za-z_]\w*)|(?:public|private|protected|static|async)\s+[\w<>[\]]+\s+([A-Za-z_]\w*)\s*\()/g)].map(m => m[1] || m[2] || m[3] || m[4]).filter(Boolean))].slice(0, 80);
    const todos = lines.map((l, i) => ({ line: i + 1, text: l.trim() })).filter(x => /\b(TODO|FIXME|HACK|BUG|SECURITY|XXX)\b/i.test(x.text)).slice(0, 30);
    return { ...base, type: "source_code", imports, classes, functions, todos };
  }
  if (/\.(properties|env|ini|cfg|conf)$/.test(lower)) {
    const keys = lines.filter(l => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith(";") && l.includes("=")).map(l => l.split("=")[0].trim()).slice(0, 100);
    return { ...base, type: "properties", key_count: keys.length, keys };
  }
  return { ...base, type: "text", head: lines.slice(0, 20).join("\n") };
}

function parseJsonDotPath(dotPath) {
  const parts = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(String(dotPath || ""))) !== null) {
    parts.push(m[2] !== undefined ? Number(m[2]) : m[1]);
  }
  return parts;
}

function jsonGetPath(obj, dotPath) {
  const parts = parseJsonDotPath(dotPath);
  let cur = obj;
  for (const k of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[k];
  }
  return cur;
}

function jsonSetPath(obj, dotPath, value) {
  const parts = parseJsonDotPath(dotPath);
  if (!parts.length) return value;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    const nextIsNum = typeof parts[i + 1] === "number";
    if (cur[k] === undefined || cur[k] === null || typeof cur[k] !== "object") {
      cur[k] = nextIsNum ? [] : {};
    }
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

function jsonDeletePath(obj, dotPath) {
  const parts = parseJsonDotPath(dotPath);
  if (!parts.length) return false;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur?.[parts[i]];
    if (cur === undefined || cur === null) return false;
  }
  const last = parts[parts.length - 1];
  if (Array.isArray(cur) && typeof last === "number") {
    if (last < 0 || last >= cur.length) return false;
    cur.splice(last, 1);
    return true;
  }
  if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, last)) {
    delete cur[last];
    return true;
  }
  return false;
}

function deepMergeObjects(target, source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) return source;
  const out = (target && typeof target === "object" && !Array.isArray(target)) ? { ...target } : {};
  for (const [k, v] of Object.entries(source)) {
    out[k] = (v && typeof v === "object" && !Array.isArray(v)) ? deepMergeObjects(out[k], v) : v;
  }
  return out;
}

function compactPatchList(patches) {
  const result = [];
  for (const pt of patches || []) {
    const key = safeEntryKey(pt.path);
    if (pt.action === "rename") {
      result.push(pt);
      continue;
    }
    const existingIdx = result.findIndex(x => safeEntryKey(x.path) === key && x.action !== "rename");
    if (existingIdx >= 0) {
      result.splice(existingIdx, 1);
    }
    result.push(pt);
  }
  return result;
}

function patchSmaliMethod(smaliText, methodSelector, mode, codeBody) {
  const lines = String(smaliText || "").split(/\r?\n/);
  let start = -1, end = -1, sig = "";
  const sel = String(methodSelector || "").trim();
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith(".method ") && (trimmed.includes(sel) || trimmed.slice(8).trim() === sel)) {
      start = i;
      sig = trimmed;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === ".end method") { end = j; break; }
      }
      break;
    }
  }
  if (start < 0 || end < 0) {
    throw new Error(`Không tìm thấy method khớp '${sel}' trong file smali.`);
  }
  const origMethod = lines.slice(start, end + 1);
  let newLines;
  if (mode === "replace_body") {
    newLines = [lines[start], ...String(codeBody || "").split(/\r?\n/), lines[end]];
  } else if (mode === "force_return_true") {
    newLines = [lines[start], "    .locals 1", "    const/4 v0, 0x1", "    return v0", lines[end]];
  } else if (mode === "force_return_false") {
    newLines = [lines[start], "    .locals 1", "    const/4 v0, 0x0", "    return v0", lines[end]];
  } else if (mode === "force_return_void") {
    newLines = [lines[start], "    .locals 0", "    return-void", lines[end]];
  } else if (mode === "inject_start") {
    let insertAt = start + 1;
    while (insertAt < end && /^\s*\.(locals|registers|param|annotation|prologue)/.test(lines[insertAt])) insertAt++;
    newLines = [...lines.slice(start, insertAt), ...String(codeBody || "").split(/\r?\n/), ...lines.slice(insertAt, end + 1)];
  } else if (mode === "inject_before_return") {
    const body = [...origMethod];
    for (let k = body.length - 2; k >= 1; k--) {
      if (body[k].trim().startsWith("return")) {
        body.splice(k, 0, ...String(codeBody || "").split(/\r?\n/));
        break;
      }
    }
    newLines = body;
  } else {
    throw new Error(`mode không hợp lệ: ${mode}`);
  }
  const out = [...lines.slice(0, start), ...newLines, ...lines.slice(end + 1)].join("\n");
  return { signature: sig, start_line: start + 1, end_line: end + 1, updated: out };
}

function setXmlAttr(tagStr, attrName, attrValue) {
  const escName = escapeRegExp(attrName);
  const re = new RegExp(`\\b${escName}="[^"]*"`);
  if (re.test(tagStr)) return tagStr.replace(re, `${attrName}="${attrValue}"`);
  return tagStr.replace(/\s*(\/?>)$/, ` ${attrName}="${attrValue}"$1`);
}

// ---------- v5.1 Static Offset Finder & Binary Inspector Helpers ----------
function parseOffsetNumber(val) {
  if (typeof val === "number" && Number.isFinite(val)) return Math.floor(val);
  const s = String(val ?? "0").trim();
  if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  throw new Error(`Offset không hợp lệ: '${val}' (hỗ trợ decimal hoặc hex 0x...)`);
}

function toHexAddr(n) {
  return "0x" + (Math.max(0, Number(n) || 0)).toString(16).toUpperCase().padStart(8, "0");
}

function parseAobPattern(patternStr) {
  const rawTokens = String(patternStr || "").trim().split(/[\s,]+/).filter(Boolean);
  if (!rawTokens.length) throw new Error("Pattern rỗng.");
  const tokens = [];
  for (const tok of rawTokens) {
    const t = tok.replace(/^0x/i, "");
    if (t === "?" || t === "??" || t === "*") {
      tokens.push(null);
    } else if (/^[0-9a-f]{2}$/i.test(t)) {
      tokens.push(parseInt(t, 16));
    } else if (/^[0-9a-f]+$/i.test(t) && t.length % 2 === 0) {
      for (let i = 0; i < t.length; i += 2) tokens.push(parseInt(t.slice(i, i + 2), 16));
    } else {
      throw new Error(`Token AOB/hex không hợp lệ: '${tok}' (dùng 'AA BB ?? CC').`);
    }
  }
  return tokens;
}

function findAobMatches(bytes, tokens, startOffset = 0, limit = 100) {
  const hits = [];
  const maxStart = bytes.length - tokens.length;
  for (let i = Math.max(0, startOffset); i <= maxStart && hits.length < limit; i++) {
    let ok = true;
    for (let j = 0; j < tokens.length; j++) {
      if (tokens[j] !== null && bytes[i + j] !== tokens[j]) { ok = false; break; }
    }
    if (ok) {
      const ctxStart = Math.max(0, i - 4);
      const ctxEnd = Math.min(bytes.length, i + tokens.length + 4);
      hits.push({
        offset: i,
        hex: toHexAddr(i),
        match_hex: [...bytes.subarray(i, i + tokens.length)].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" "),
        context_hex: [...bytes.subarray(ctxStart, ctxEnd)].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" "),
      });
    }
  }
  return hits;
}

function encodeStringForSearch(str, encoding = "utf8") {
  const s = String(str ?? "");
  if (encoding === "utf16le" || encoding === "utf16be") {
    const out = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      if (encoding === "utf16le") { out[i * 2] = code & 0xff; out[i * 2 + 1] = (code >> 8) & 0xff; }
      else { out[i * 2] = (code >> 8) & 0xff; out[i * 2 + 1] = code & 0xff; }
    }
    return out;
  }
  return new TextEncoder().encode(s);
}

function encodeNumericValue(value, dataType, endian = "le") {
  const le = String(endian || "le").toLowerCase() !== "be";
  const num = Number(value);
  if (!Number.isFinite(num)) throw new Error(`Giá trị số không hợp lệ: ${value}`);
  let buf;
  switch (dataType) {
    case "int8": buf = new ArrayBuffer(1); new DataView(buf).setInt8(0, num); break;
    case "uint8": buf = new ArrayBuffer(1); new DataView(buf).setUint8(0, num); break;
    case "int16": buf = new ArrayBuffer(2); new DataView(buf).setInt16(0, num, le); break;
    case "uint16": buf = new ArrayBuffer(2); new DataView(buf).setUint16(0, num, le); break;
    case "int32": buf = new ArrayBuffer(4); new DataView(buf).setInt32(0, num, le); break;
    case "uint32": buf = new ArrayBuffer(4); new DataView(buf).setUint32(0, num, le); break;
    case "float32": buf = new ArrayBuffer(4); new DataView(buf).setFloat32(0, num, le); break;
    case "float64": buf = new ArrayBuffer(8); new DataView(buf).setFloat64(0, num, le); break;
    default: throw new Error(`data_type không hợp lệ: ${dataType}`);
  }
  return new Uint8Array(buf);
}

function inspectValuesAtOffset(bytes, offset) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rem = bytes.length - offset;
  if (offset < 0 || rem <= 0) throw new Error(`Offset ${offset} vượt kích thước buffer (${bytes.length} bytes).`);
  const out = { offset, hex: toHexAddr(offset), remaining_bytes: rem };
  if (rem >= 1) { out.int8 = dv.getInt8(offset); out.uint8 = dv.getUint8(offset); }
  if (rem >= 2) {
    out.int16_le = dv.getInt16(offset, true); out.int16_be = dv.getInt16(offset, false);
    out.uint16_le = dv.getUint16(offset, true); out.uint16_be = dv.getUint16(offset, false);
  }
  if (rem >= 4) {
    out.int32_le = dv.getInt32(offset, true); out.int32_be = dv.getInt32(offset, false);
    out.uint32_le = dv.getUint32(offset, true); out.uint32_be = dv.getUint32(offset, false);
    out.float32_le = dv.getFloat32(offset, true); out.float32_be = dv.getFloat32(offset, false);
  }
  if (rem >= 8) {
    out.float64_le = dv.getFloat64(offset, true); out.float64_be = dv.getFloat64(offset, false);
    out.int64_le = dv.getBigInt64(offset, true).toString();
    out.uint64_le = dv.getBigUint64(offset, true).toString();
  }
  const preview = bytes.subarray(offset, Math.min(bytes.length, offset + 32));
  out.raw_hex = [...preview].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
  out.ascii = [...preview].map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : ".").join("");
  return out;
}

function parseBinaryHeaders(bytes) {
  const info = { size_bytes: bytes.length, format: "unknown", magic_hex: [...bytes.subarray(0, Math.min(8, bytes.length))].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ") };
  if (bytes.length < 4) return info;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // ELF
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    info.format = "ELF";
    const is64 = bytes[4] === 2;
    const le = bytes[5] === 1;
    info.elf_class = is64 ? "ELF64" : "ELF32";
    info.endianness = le ? "little-endian" : "big-endian";
    if (bytes.length >= 20) {
      info.type = dv.getUint16(16, le);
      const archMap = { 3: "x86", 40: "ARM", 62: "x86_64", 183: "ARM64/AArch64" };
      const mach = dv.getUint16(18, le);
      info.machine = archMap[mach] || `0x${mach.toString(16)}`;
    }
    if (is64 && bytes.length >= 64) {
      info.entry_point = "0x" + dv.getBigUint64(24, le).toString(16).toUpperCase();
      info.phoff = "0x" + dv.getBigUint64(32, le).toString(16).toUpperCase();
      info.shoff = "0x" + dv.getBigUint64(40, le).toString(16).toUpperCase();
      info.phnum = dv.getUint16(56, le);
      info.shnum = dv.getUint16(60, le);
    } else if (!is64 && bytes.length >= 52) {
      info.entry_point = toHexAddr(dv.getUint32(24, le));
      info.phoff = toHexAddr(dv.getUint32(28, le));
      info.shoff = toHexAddr(dv.getUint32(32, le));
      info.phnum = dv.getUint16(44, le);
      info.shnum = dv.getUint16(48, le);
    }
    return info;
  }
  // DEX
  if (bytes[0] === 0x64 && bytes[1] === 0x65 && bytes[2] === 0x78 && bytes[3] === 0x0a) {
    info.format = "DEX";
    info.version = new TextDecoder().decode(bytes.subarray(4, 7));
    if (bytes.length >= 112) {
      info.file_size = dv.getUint32(32, true);
      info.header_size = dv.getUint32(36, true);
      info.string_ids = { count: dv.getUint32(56, true), offset: toHexAddr(dv.getUint32(60, true)) };
      info.type_ids = { count: dv.getUint32(64, true), offset: toHexAddr(dv.getUint32(68, true)) };
      info.proto_ids = { count: dv.getUint32(72, true), offset: toHexAddr(dv.getUint32(76, true)) };
      info.field_ids = { count: dv.getUint32(80, true), offset: toHexAddr(dv.getUint32(84, true)) };
      info.method_ids = { count: dv.getUint32(88, true), offset: toHexAddr(dv.getUint32(92, true)) };
      info.class_defs = { count: dv.getUint32(96, true), offset: toHexAddr(dv.getUint32(100, true)) };
      info.data = { size: dv.getUint32(104, true), offset: toHexAddr(dv.getUint32(108, true)) };
    }
    return info;
  }
  // ZIP / APK / JAR
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) { info.format = "ZIP/APK/JAR"; return info; }
  // Android Binary XML (AXML)
  if (bytes[0] === 0x03 && bytes[1] === 0x00 && bytes[2] === 0x08 && bytes[3] === 0x00) { info.format = "Android Binary XML (AXML)"; return info; }
  // ARSC
  if (bytes[0] === 0x02 && bytes[1] === 0x00 && bytes[2] === 0x0c && bytes[3] === 0x00) { info.format = "Android Resource Table (ARSC)"; return info; }
  // Java Class
  if (bytes[0] === 0xca && bytes[1] === 0xfe && bytes[2] === 0xba && bytes[3] === 0xbe) { info.format = "Java Class"; return info; }
  // WASM
  if (bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) { info.format = "WebAssembly (WASM)"; return info; }
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) { info.format = "PNG"; return info; }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) { info.format = "JPEG"; return info; }
  // PDF
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) { info.format = "PDF"; return info; }
  // GZIP
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) { info.format = "GZIP"; return info; }
  return info;
}

async function resolveBinaryBytes(args, env) {
  if (args.content !== undefined) {
    return args.encoding === "base64" ? base64ToBytes(args.content) : new TextEncoder().encode(String(args.content));
  }
  if (args.base64_input !== undefined) {
    return base64ToBytes(args.base64_input);
  }
  if (!args.path) throw new Error("Cần truyền 'path', 'content', hoặc 'base64_input'.");
  const ws = await ensureWorkspaceRepo(env);
  const latest = await getLatestEntryContent(ws, args.path, env);
  if (latest.content === null) throw new Error(`Chưa có '${args.path}' trong cache. Hãy đồng bộ hoặc truyền content/base64_input.`);
  return (args.encoding === "base64" || latest.encoding === "base64") ? base64ToBytes(latest.content) : new TextEncoder().encode(latest.content);
}

// ---------- v5.2 Standard Android NDK / JNI & lib/<abi>/*.so Helpers ----------
const ABI_TO_ELF_ARCH = {
  "arm64-v8a": "ARM64/AArch64",
  "armeabi-v7a": "ARM",
  "armeabi": "ARM",
  "x86": "x86",
  "x86_64": "x86_64",
};

function sanitizeLibName(name) {
  let clean = String(name || "native").replace(/\.so$/i, "").replace(/^lib/i, "").replace(/[^a-zA-Z0-9_]/g, "_");
  if (!clean) clean = "native";
  return clean;
}

function buildNdkSoProject(projectName = "NexusNative", packageName = "com.nexus.nativeapp", libName = "native", abis = ["arm64-v8a", "armeabi-v7a", "x86_64"]) {
  const safeName = String(projectName || "NexusNative").replace(/[^a-zA-Z0-9._-]/g, "");
  const safePkg = String(packageName || "com.nexus.nativeapp").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const pkgPath = safePkg.replace(/\./g, "/");
  const jniPkg = safePkg.replace(/\./g, "_");
  const cleanLib = sanitizeLibName(libName);
  const validAbis = (Array.isArray(abis) && abis.length ? abis : ["arm64-v8a", "armeabi-v7a", "x86_64"])
    .filter(a => Object.prototype.hasOwnProperty.call(ABI_TO_ELF_ARCH, a));
  const abiList = validAbis.length ? validAbis : ["arm64-v8a", "armeabi-v7a"];
  const abiSteps = abiList.map(abi => `      - name: Build ${abi}
        run: |
          cmake -S . -B build/${abi} \\
            -DCMAKE_TOOLCHAIN_FILE="$ANDROID_NDK_HOME/build/cmake/android.toolchain.cmake" \\
            -DANDROID_ABI=${abi} \\
            -DANDROID_PLATFORM=android-24 \\
            -DCMAKE_BUILD_TYPE=Release
          cmake --build build/${abi} --config Release -j$(nproc)
          mkdir -p dist/lib/${abi}
          cp build/${abi}/lib${cleanLib}.so dist/lib/${abi}/`).join("\n");

  return [
    {
      path: ".github/workflows/build.yml",
      content: `name: Build Android Native (.so)
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  build-so:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Locate Android NDK
        run: |
          echo "ANDROID_NDK_HOME=$ANDROID_NDK_LATEST_HOME" >> "$GITHUB_ENV"
          ls -la "$ANDROID_NDK_LATEST_HOME"
${abiSteps}
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-so-libs
          path: dist/lib/**/*.so
`,
    },
    {
      path: "CMakeLists.txt",
      content: `cmake_minimum_required(VERSION 3.18.1)
project(${safeName} LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(${cleanLib} SHARED
    src/main/cpp/${cleanLib}.cpp
)

find_library(log-lib log)
target_link_libraries(${cleanLib}
    \${log-lib}
)
`,
    },
    {
      path: `src/main/cpp/${cleanLib}.cpp`,
      content: `#include <jni.h>
#include <string>
#include <android/log.h>

#define LOG_TAG "${safeName}"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)

extern "C" JNIEXPORT jstring JNICALL
Java_${jniPkg}_NativeBridge_getVersion(JNIEnv* env, jclass /* clazz */) {
    LOGI("lib${cleanLib}.so loaded");
    return env->NewStringUTF("${safeName} v1.0.0");
}

extern "C" JNIEXPORT jint JNICALL
Java_${jniPkg}_NativeBridge_addNumbers(JNIEnv* /* env */, jclass /* clazz */, jint a, jint b) {
    return a + b;
}
`,
    },
    {
      path: `src/main/java/${pkgPath}/NativeBridge.java`,
      content: `package ${safePkg};

public final class NativeBridge {
    static {
        System.loadLibrary("${cleanLib}");
    }

    private NativeBridge() {}

    public static native String getVersion();
    public static native int addNumbers(int a, int b);
}
`,
    },
    {
      path: "README.md",
      content: `# ${safeName} (Android NDK .so)

- Output libraries: \`dist/lib/<abi>/lib${cleanLib}.so\`
- ABIs: ${abiList.join(", ")}
- Package: \`${safePkg}\`
- Build automatically via GitHub Actions (\`.github/workflows/build.yml\`).
`,
    },
  ];
}

function buildJniStubPair(packageName, className, methodName, returnType = "String", params = []) {
  const safePkg = String(packageName || "com.nexus.nativeapp").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const safeCls = String(className || "NativeBridge").replace(/[^a-zA-Z0-9_]/g, "");
  const safeMethod = String(methodName || "hello").replace(/[^a-zA-Z0-9_]/g, "");
  const jniPkg = safePkg.replace(/\./g, "_");
  const javaToJni = { void: "void", boolean: "jboolean", int: "jint", long: "jlong", float: "jfloat", double: "jdouble", String: "jstring" };
  const jniRet = javaToJni[returnType] || "jobject";
  const jParams = (params || []).map(x => `${x.type || "int"} ${String(x.name || "arg").replace(/[^a-zA-Z0-9_]/g, "")}`).join(", ");
  const cParams = (params || []).map(x => `${javaToJni[x.type] || "jobject"} ${String(x.name || "arg").replace(/[^a-zA-Z0-9_]/g, "")}`).join(", ");
  const cSigParams = cParams ? `JNIEnv* env, jclass /* clazz */, ${cParams}` : `JNIEnv* env, jclass /* clazz */`;
  const retStmt = returnType === "void" ? "    // TODO: implement" : returnType === "String" ? '    return env->NewStringUTF("ok");' : "    return 0;";
  return {
    java_declaration: `public static native ${returnType} ${safeMethod}(${jParams});`,
    cpp_stub: `extern "C" JNIEXPORT ${jniRet} JNICALL\nJava_${jniPkg}_${safeCls}_${safeMethod}(${cSigParams}) {\n${retStmt}\n}\n`,
  };
}

// ---------- Templates & GUI/Key Module Generator ----------
function buildGuiKeyModule(pkg, title = "Nexus ModMenu", validKeys = ["NEXUS-DEMO-2026"], tabs = ["Main", "Visual", "Config"]) {
  const safePkg = String(pkg || "com.nexus.modmenu").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const pkgPath = safePkg.replace(/\./g, "/");
  const keysJson = JSON.stringify(validKeys);
  const tabsCode = tabs.map(t => `"${String(t).replace(/"/g, "")}"`).join(", ");

  return [
    {
      path: `app/src/main/java/${pkgPath}/KeyGateActivity.java`,
      content: `package ${safePkg};
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.provider.Settings;
import android.net.Uri;
import android.widget.*;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class KeyGateActivity extends Activity {
    private static final Set<String> VALID_KEYS = new HashSet<>(Arrays.asList(${keysJson.slice(1, -1)}));

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        SharedPreferences sp = getSharedPreferences("nexus_key", MODE_PRIVATE);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#111317"));
        root.setPadding(64, 120, 64, 64);

        TextView tv = new TextView(this);
        tv.setText("${title}");
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(22);
        root.addView(tv);

        EditText input = new EditText(this);
        input.setHint("Nhập Key kích hoạt...");
        input.setTextColor(Color.WHITE);
        input.setHintTextColor(Color.GRAY);
        input.setText(sp.getString("key", ""));
        root.addView(input);

        Button btn = new Button(this);
        btn.setText("Kích hoạt & Mở Menu");
        btn.setBackgroundColor(Color.parseColor("#10b981"));
        btn.setTextColor(Color.parseColor("#041d15"));
        root.addView(btn);

        TextView status = new TextView(this);
        status.setTextColor(Color.parseColor("#f87171"));
        root.addView(status);

        btn.setOnClickListener(v -> {
            String k = input.getText().toString().trim();
            if (!VALID_KEYS.contains(k)) {
                status.setText("Key không hợp lệ!");
                return;
            }
            sp.edit().putString("key", k).apply();
            if (!Settings.canDrawOverlays(this)) {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
                status.setText("Hãy cấp quyền vẽ trên ứng dụng khác rồi bấm lại.");
                return;
            }
            startService(new Intent(this, OverlayMenuService.class));
            status.setTextColor(Color.parseColor("#34d399"));
            status.setText("Đã bật Menu nổi!");
        });
        setContentView(root);
    }
}
`,
    },
    {
      path: `app/src/main/java/${pkgPath}/OverlayMenuService.java`,
      content: `package ${safePkg};
import android.app.Service;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.IBinder;
import android.view.*;
import android.widget.*;

public class OverlayMenuService extends Service {
    private WindowManager wm;
    private View root;
    private boolean expanded = false;
    private final String[] TABS = new String[]{${tabsCode}};

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = 60; lp.y = 220;

        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setBackgroundColor(Color.parseColor("#E6111317"));
        wrap.setPadding(24, 16, 24, 16);

        Button toggle = new Button(this);
        toggle.setText("${title}");
        toggle.setTextColor(Color.WHITE);
        toggle.setBackgroundColor(Color.parseColor("#10b981"));
        wrap.addView(toggle);

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setVisibility(View.GONE);
        for (String t : TABS) {
            CheckBox cb = new CheckBox(this);
            cb.setText(t);
            cb.setTextColor(Color.WHITE);
            panel.addView(cb);
        }
        Button closeBtn = new Button(this);
        closeBtn.setText("Đóng Menu");
        closeBtn.setOnClickListener(v -> stopSelf());
        panel.addView(closeBtn);
        wrap.addView(panel);

        toggle.setOnClickListener(v -> {
            expanded = !expanded;
            panel.setVisibility(expanded ? View.VISIBLE : View.GONE);
        });
        toggle.setOnTouchListener(new View.OnTouchListener() {
            int ix, iy; float tx, ty;
            @Override public boolean onTouch(View v, MotionEvent e) {
                if (e.getAction() == MotionEvent.ACTION_DOWN) { ix = lp.x; iy = lp.y; tx = e.getRawX(); ty = e.getRawY(); return false; }
                if (e.getAction() == MotionEvent.ACTION_MOVE) {
                    lp.x = ix + (int)(e.getRawX() - tx);
                    lp.y = iy + (int)(e.getRawY() - ty);
                    wm.updateViewLayout(wrap, lp);
                    return true;
                }
                return false;
            }
        });

        root = wrap;
        wm.addView(root, lp);
    }

    @Override public void onDestroy() {
        super.onDestroy();
        if (root != null && wm != null) wm.removeView(root);
    }
}
`,
    },
    {
      path: "app/src/main/AndroidManifest.xml",
      content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
  <uses-permission android:name="android.permission.INTERNET" />
  <application android:label="${title}" android:theme="@android:style/Theme.Material.NoActionBar">
    <activity android:name=".KeyGateActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
      </intent-filter>
    </activity>
    <service android:name=".OverlayMenuService" android:exported="false" />
  </application>
</manifest>
`,
    },
  ];
}

function getBuildTemplate(template, name = "NexusProject", packageName = "com.nexus.mod") {
  const safeName = String(name || "NexusProject").replace(/[^a-zA-Z0-9._-]/g, "");
  const safePkg = String(packageName || "com.nexus.mod").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const pkgPath = safePkg.replace(/\./g, "/");

  if (template === "android_overlay_mod" || template === "android_apk") {
    const base = [
      {
        path: ".github/workflows/build.yml",
        content: `name: Build Android APK
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'
      - uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.7'
      - name: Build Debug APK
        run: gradle assembleDebug --no-daemon
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-apk
          path: app/build/outputs/apk/debug/*.apk
`,
      },
      { path: "settings.gradle", content: `pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\ndependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }\nrootProject.name = "${safeName}"\ninclude ':app'\n` },
      { path: "build.gradle", content: `plugins { id 'com.android.application' version '8.5.0' apply false }\n` },
      { path: "gradle.properties", content: `org.gradle.jvmargs=-Xmx2048m\nandroid.useAndroidX=false\nandroid.nonTransitiveRClass=true\n` },
      { path: "app/build.gradle", content: `plugins { id 'com.android.application' }\nandroid { namespace '${safePkg}'; compileSdk 34; defaultConfig { applicationId "${safePkg}"; minSdk 24; targetSdk 34; versionCode 1; versionName "1.0" }; compileOptions { sourceCompatibility JavaVersion.VERSION_17; targetCompatibility JavaVersion.VERSION_17 } }\n` },
    ];
    if (template === "android_overlay_mod") return [...base, ...buildGuiKeyModule(safePkg, safeName)];
    return [
      ...base,
      { path: "app/src/main/AndroidManifest.xml", content: `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <application android:label="${safeName}" android:theme="@android:style/Theme.Material.NoActionBar">\n    <activity android:name=".MainActivity" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity>\n  </application>\n</manifest>\n` },
      { path: `app/src/main/java/${pkgPath}/MainActivity.java`, content: `package ${safePkg};\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.widget.TextView;\npublic class MainActivity extends Activity { @Override protected void onCreate(Bundle b) { super.onCreate(b); TextView tv = new TextView(this); tv.setText("${safeName}"); setContentView(tv); } }\n` },
    ];
  }
  if (template === "minecraft_bedrock_addon") {
    return [
      { path: ".github/workflows/build.yml", content: `name: Build Minecraft Bedrock Addon\non:\n  push:\n    branches: [ main, master ]\n  workflow_dispatch:\njobs:\n  pack:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: python3 -c "import glob,json; [json.load(open(f)) for f in glob.glob('**/*.json', recursive=True)]"\n      - run: zip -r ${safeName}.mcaddon behavior_pack resource_pack 2>/dev/null || zip -r ${safeName}.mcaddon . -x ".git/*" ".github/*"\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${safeName}-mcaddon\n          path: ${safeName}.mcaddon\n` },
      { path: "behavior_pack/manifest.json", content: JSON.stringify({ format_version: 2, header: { name: `${safeName} BP`, uuid: "11111111-1111-4111-8111-111111111111", version: [1, 0, 0], min_engine_version: [1, 20, 0] }, modules: [{ type: "data", uuid: "22222222-2222-4222-8222-222222222222", version: [1, 0, 0] }] }, null, 2) },
      { path: "resource_pack/manifest.json", content: JSON.stringify({ format_version: 2, header: { name: `${safeName} RP`, uuid: "33333333-3333-4333-8333-333333333333", version: [1, 0, 0], min_engine_version: [1, 20, 0] }, modules: [{ type: "resources", uuid: "44444444-4444-4444-8444-444444444444", version: [1, 0, 0] }] }, null, 2) },
    ];
  }
  if (template === "android_ndk_so") {
    return buildNdkSoProject(safeName, safePkg, safeName.toLowerCase());
  }
  if (template === "minecraft_java_mod") {
    return [
      { path: ".github/workflows/build.yml", content: `name: Build Minecraft Java Mod (.jar)\non:\n  push:\n    branches: [ main, master ]\n  workflow_dispatch:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: '21'\n      - uses: gradle/actions/setup-gradle@v4\n        with:\n          gradle-version: '8.10'\n      - run: gradle build --no-daemon\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${safeName}-jar\n          path: build/libs/*.jar\n` },
      { path: "build.gradle", content: `plugins { id 'java' }\ngroup = '${safePkg}'\nversion = '1.0.0'\njava { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\n` },
      { path: "settings.gradle", content: `rootProject.name = '${safeName}'\n` },
    ];
  }
  if (template === "python_cli") {
    return [
      { path: ".github/workflows/build.yml", content: `name: Build Python Project\non:\n  push:\n    branches: [ main, master ]\n  workflow_dispatch:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n      - run: python3 -m compileall -q .\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${safeName}-python\n          path: "*.py"\n` },
      { path: "main.py", content: `print("${safeName} ready")\n` },
    ];
  }
  if (template === "node_js") {
    return [
      { path: ".github/workflows/build.yml", content: `name: Build Node.js Project\non:\n  push:\n    branches: [ main, master ]\n  workflow_dispatch:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: '20'\n      - run: node --check index.js\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${safeName}-node\n          path: "*.js"\n` },
      { path: "index.js", content: `console.log("${safeName} ready");\n` },
    ];
  }
  return [
    { path: ".github/workflows/build.yml", content: `name: Build Web App\non:\n  push:\n    branches: [ main, master ]\n  workflow_dispatch:\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${safeName}-web\n          path: "*.html"\n` },
    { path: "index.html", content: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeName}</title></head><body><h1>${safeName}</h1></body></html>` },
  ];
}

// ---------- 22 MCP Tools ----------
const TOOLS = [
  { name: "ping", description: "Check Nexus MCP v5.0 health, tool count, and GitHub status.", inputSchema: { type: "object", properties: {} } },
  {
    name: "app_get_session",
    description: "Read metadata & entry tree of the APK/JAR/ZIP currently loaded in Nexus AI Studio app. Call FIRST whenever editing the user's loaded file.",
    inputSchema: { type: "object", properties: { filter: { type: "string" }, limit: { type: "number" } } },
  },
  {
    name: "app_search_entries",
    description: "Search file paths inside the loaded APK/JAR/ZIP using keyword or regex (e.g. manifest|\\.so$|activity|login|key).",
    inputSchema: { type: "object", properties: { pattern: { type: "string" }, limit: { type: "number" } }, required: ["pattern"] },
  },
  {
    name: "app_read_entry",
    description: "Read a file inside the loaded APK/JAR/ZIP. If not yet uploaded, automatically queues a read request for the app.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "app_inspect_manifest",
    description: "Inspect synced AndroidManifest.xml (decoded AXML or plain XML): detects existing permissions, components, and missing common permissions like SYSTEM_ALERT_WINDOW/INTERNET/MANAGE_EXTERNAL_STORAGE.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "app_edit_text_entry",
    description: "Surgical find/replace or append/prepend inside a synced text file and automatically queue the modified file as a patch back to the app.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        find: { type: "string", description: "Exact string to replace (optional if using append/prepend)" },
        replace: { type: "string" },
        append: { type: "string" },
        prepend: { type: "string" },
        replace_all: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["path"],
    },
  },
  {
    name: "app_add_permission",
    description: "Add one or more Android <uses-permission> entries into AndroidManifest.xml (plain XML) or queue a safe manifest-permissions patch note if original manifest is binary AXML.",
    inputSchema: {
      type: "object",
      properties: {
        permissions: { type: "array", items: { type: "string" }, description: "e.g. ['android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.INTERNET']" },
      },
      required: ["permissions"],
    },
  },
  {
    name: "app_generate_gui_key_module",
    description: "Generate a complete Android floating GUI + Key Gate + Overlay Service module (like ModMenu/BMG style). Can push to a separate GitHub repo for APK build OR queue into the workspace patch list.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        package_name: { type: "string" },
        valid_keys: { type: "array", items: { type: "string" } },
        tabs: { type: "array", items: { type: "string" } },
        target_repo: { type: "string", description: "Optional non-Studio owner/repo to push directly to" },
        queue_as_patch: { type: "boolean", description: "Queue generated files into Nexus workspace patches" },
      },
    },
  },
  {
    name: "app_queue_patch",
    description: "Queue replace / add / delete / rename patches to apply straight into the loaded APK/JAR/ZIP in Nexus Studio app (native streaming ZipFile repack).",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        patches: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              action: { type: "string", enum: ["replace", "add", "delete", "rename", "replace_text", "regex_replace", "insert_before", "insert_after", "prepend", "append", "edit_lines"] },
              find: { type: "string", description: "Anchor text or regex for surgical actions" },
              replace_all: { type: "boolean" },
              flags: { type: "string" },
              start_line: { type: "number" },
              end_line: { type: "number" },
              allow_shrink: { type: "boolean", description: "Must be true to overwrite an existing file with >25% smaller content" },
              new_path: { type: "string", description: "Required when action=rename" },
              content: { type: "string" },
              encoding: { type: "string", enum: ["utf8", "base64"] },
            },
            required: ["path", "action"],
          },
        },
      },
      required: ["patches"],
    },
  },
  {
    name: "app_clear_session",
    description: "Clear pending patches and/or read requests in the workspace bridge.",
    inputSchema: { type: "object", properties: { clear_patches: { type: "boolean" }, clear_requests: { type: "boolean" } } },
  },
  { name: "github_list_repos", description: "List accessible GitHub repositories.", inputSchema: { type: "object", properties: { token: { type: "string" } } } },
  {
    name: "github_create_repo",
    description: "Create a brand-new GitHub repo (never overwrites MyMCMod Studio) with optional CI build template.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        private: { type: "boolean" },
        template: { type: "string", enum: ["android_apk", "android_overlay_mod", "android_ndk_so", "minecraft_java_mod", "minecraft_bedrock_addon", "web_app", "python_cli", "node_js"] },
        package_name: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "github_init_build_template",
    description: "Add a working CI build workflow & starter files to an existing non-Studio repo.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        template: { type: "string", enum: ["android_apk", "android_overlay_mod", "android_ndk_so", "minecraft_java_mod", "minecraft_bedrock_addon", "web_app", "python_cli", "node_js"] },
        name: { type: "string" },
        package_name: { type: "string" },
        branch: { type: "string" },
      },
      required: ["repo", "template"],
    },
  },
  {
    name: "github_search_repo_files",
    description: "List/search all file paths across an entire GitHub repo tree recursively.",
    inputSchema: { type: "object", properties: { repo: { type: "string" }, branch: { type: "string" }, pattern: { type: "string" } }, required: ["repo"] },
  },
  {
    name: "github_list_files",
    description: "List files in a GitHub repo directory.",
    inputSchema: { type: "object", properties: { repo: { type: "string" }, path: { type: "string" }, branch: { type: "string" }, token: { type: "string" } }, required: ["repo"] },
  },
  {
    name: "github_read_file",
    description: "Read a UTF-8 file from a GitHub repo.",
    inputSchema: { type: "object", properties: { repo: { type: "string" }, path: { type: "string" }, branch: { type: "string" }, token: { type: "string" } }, required: ["repo", "path"] },
  },
  {
    name: "github_push_atomic",
    description: "Push/delete multiple files in 1 atomic commit (parallel 8x blobs). Protects MyMCMod Studio repo unless allow_studio_overwrite=true.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        branch: { type: "string" },
        message: { type: "string" },
        allow_studio_overwrite: { type: "boolean" },
        delete_paths: { type: "array", items: { type: "string" } },
        files: {
          type: "array",
          items: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, encoding: { type: "string", enum: ["utf8", "base64"] } }, required: ["path", "content"] },
        },
        token: { type: "string" },
      },
      required: ["repo"],
    },
  },
  {
    name: "github_get_build_status",
    description: "Fetch GitHub Actions run status, failed steps, and downloadable artifacts.",
    inputSchema: { type: "object", properties: { repo: { type: "string" }, limit: { type: "number" }, token: { type: "string" } }, required: ["repo"] },
  },
  {
    name: "github_trigger_build",
    description: "Dispatch a GitHub Actions workflow.",
    inputSchema: { type: "object", properties: { repo: { type: "string" }, workflow: { type: "string" }, branch: { type: "string" }, token: { type: "string" } }, required: ["repo", "workflow"] },
  },
  { name: "validate_code", description: "Static syntax validator (JSON, YAML, JS/TS, Java/Kotlin, HTML, XML).", inputSchema: { type: "object", properties: { filename: { type: "string" }, code: { type: "string" } }, required: ["filename", "code"] } },
  { name: "auto_fix_code", description: "Auto-fix common syntax errors and re-validate.", inputSchema: { type: "object", properties: { filename: { type: "string" }, code: { type: "string" } }, required: ["filename", "code"] } },
  { name: "fetch_url_text", description: "Fetch public HTTPS docs or URL text.", inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } },
  {
    name: "app_generate_svg_asset",
    description: "Generate a clean SVG image or Android Vector Drawable XML icon/banner/button and queue it straight into the workspace patch list (or push to a non-Studio GitHub repo).",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string", description: "Target path, e.g. res/drawable/ic_nexus.xml or assets/logo.svg" },
        format: { type: "string", enum: ["svg", "android_vector"], description: "Default svg" },
        label: { type: "string", description: "Short text/initials to display" },
        primary_color: { type: "string", description: "Hex color, e.g. #10b981" },
        bg_color: { type: "string", description: "Hex color, e.g. #111317" },
        width: { type: "number" },
        height: { type: "number" },
        target_repo: { type: "string" },
        queue_as_patch: { type: "boolean" },
      },
      required: ["filename"],
    },
  },
  {
    name: "app_add_string_resource",
    description: "Add or update <string name=\"...\"> entries in res/values/strings.xml (or queue a clean strings patch file).",
    inputSchema: {
      type: "object",
      properties: {
        entries: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] },
        },
        path: { type: "string", description: "Default res/values/strings.xml" },
      },
      required: ["entries"],
    },
  },
  {
    name: "app_add_color_resource",
    description: "Add or update <color name=\"...\"> entries in res/values/colors.xml.",
    inputSchema: {
      type: "object",
      properties: {
        entries: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] },
        },
        path: { type: "string", description: "Default res/values/colors.xml" },
      },
      required: ["entries"],
    },
  },
  {
    name: "app_dump_strings",
    description: "Extract readable UI/config text strings (UTF-8/ASCII) with character offsets from a synced file entry or provided text for localization and inspection.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Synced entry path (optional if text is provided)" },
        text: { type: "string", description: "Optional raw text to extract strings from" },
        min_length: { type: "number", description: "Default 4" },
        limit: { type: "number", description: "Default 200" },
      },
    },
  },
  {
    name: "app_file_checksum",
    description: "Compute SHA-256 hash, byte size, and line count for a synced file entry or raw text content to verify integrity before/after editing.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        text: { type: "string" },
      },
    },
  },
  {
    name: "app_diff_entries",
    description: "Compare original vs modified text line-by-line to review changes before queuing a patch.",
    inputSchema: {
      type: "object",
      properties: {
        original: { type: "string" },
        modified: { type: "string" },
        max_lines: { type: "number", description: "Default 120" },
      },
      required: ["original", "modified"],
    },
  },
  {
    name: "app_batch_replace",
    description: "Run find/replace across multiple synced text entries in one call and queue all updated files as patches.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "Synced entry paths to update" },
        find: { type: "string" },
        replace: { type: "string" },
        summary: { type: "string" },
      },
      required: ["paths", "find", "replace"],
    },
  },
  {
    name: "app_inspect_archive_structure",
    description: "Analyze folder structure, extension breakdown, and entry counts of the APK/JAR/ZIP currently loaded in Nexus AI Studio.",
    inputSchema: { type: "object", properties: {} },
  },
  // ---------- v5.0 Universal Dissect / Edit / Add / Delete / Remake / Build Tools ----------
  {
    name: "app_list_synced_files",
    description: "List all files currently cached inside workspace files/ (ready for immediate reading, dissecting, or editing without waiting for app sync).",
    inputSchema: { type: "object", properties: { filter: { type: "string" } } },
  },
  {
    name: "app_dissect_entry",
    description: "Deeply dissect/analyze any synced file (XML/Manifest, JSON, Smali, Java/Kotlin/JS/TS/Python/C/Go, Properties, Text). Extracts structure, classes, methods, imports, URLs, IPs, permissions, package refs, and TODO/security notes.",
    inputSchema: { type: "object", properties: { path: { type: "string" }, text: { type: "string", description: "Optional raw content to dissect directly" } } },
  },
  {
    name: "app_read_entry_lines",
    description: "Read a specific line range of a synced file (including latest pending patch state) with line numbers.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        start_line: { type: "number", description: "1-indexed, default 1" },
        end_line: { type: "number", description: "1-indexed, default start_line + 199" },
      },
      required: ["path"],
    },
  },
  {
    name: "app_search_in_content",
    description: "Search text or regex INSIDE the content of synced files (or latest pending patches), returning matching lines, line numbers, and context.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        paths: { type: "array", items: { type: "string" }, description: "Optional subset of paths; omit to scan all synced files" },
        is_regex: { type: "boolean", description: "Default false (literal search)" },
        case_sensitive: { type: "boolean", description: "Default false" },
        context_lines: { type: "number", description: "Default 1" },
        limit: { type: "number", description: "Max total matches, default 80" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "app_find_urls_and_secrets",
    description: "Scan synced files for hardcoded URLs, API endpoints, IP addresses, webhooks, API keys/tokens, email addresses, and debug flags.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, description: "Optional subset; omit to scan all synced files" },
      },
    },
  },
  {
    name: "app_inspect_smali",
    description: "Dissect a .smali file: class header, superclass, interfaces, fields, methods (signatures, lines, invoke calls, const-strings, returns), and highlights license/key/auth/ads/root/ssl checks.",
    inputSchema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } } },
  },
  {
    name: "app_hex_inspect",
    description: "Inspect a synced entry (UTF-8 or base64) or raw base64/text as a hex dump + ASCII table at any byte offset/length.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        offset: { type: "number", description: "Byte offset, default 0" },
        length: { type: "number", description: "Max 2048, default 256" },
      },
    },
  },
  {
    name: "app_write_entry",
    description: "Create a brand-new file or completely overwrite/remake an existing file in the APK/JAR/ZIP patch queue (supports utf8 or base64, optional auto_fix & validation).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        action: { type: "string", enum: ["add", "replace"], description: "Auto-detected if omitted" },
        encoding: { type: "string", enum: ["utf8", "base64"], description: "Default utf8" },
        auto_fix: { type: "boolean" },
        allow_shrink: { type: "boolean", description: "Required true if intentionally shrinking an existing >4KB file by >25%" },
        allow_syntax_errors: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "app_edit_entry_lines",
    description: "Surgically edit a synced file (or latest pending patch) by exact 1-indexed line numbers: replace_lines, insert_before, insert_after, or delete_lines.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        mode: { type: "string", enum: ["replace_lines", "insert_before", "insert_after", "delete_lines"] },
        start_line: { type: "number" },
        end_line: { type: "number", description: "Inclusive; defaults to start_line" },
        content: { type: "string", description: "New line(s) for replace/insert modes" },
        summary: { type: "string" },
      },
      required: ["path", "mode", "start_line"],
    },
  },
  {
    name: "app_regex_replace",
    description: "Regex find & replace inside a synced file (or latest pending patch) with capture groups ($1, $2), flags, and optional dry_run preview.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        pattern: { type: "string" },
        replace: { type: "string" },
        flags: { type: "string", description: "Default 'g'" },
        dry_run: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["path", "pattern", "replace"],
    },
  },
  {
    name: "app_delete_entries",
    description: "Delete one or more file entries from the APK/JAR/ZIP (explicit paths list and/or regex pattern matched against session.json entries). Great for stripping ads, unused ABIs, bloat, or META-INF files.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" } },
        pattern: { type: "string", description: "Optional regex to match entries in session.json" },
        dry_run: { type: "boolean" },
        summary: { type: "string" },
      },
    },
  },
  {
    name: "app_rename_move_entry",
    description: "Rename or move one or more entries inside the APK/JAR/ZIP via queued rename patches.",
    inputSchema: {
      type: "object",
      properties: {
        moves: {
          type: "array",
          items: {
            type: "object",
            properties: { from: { type: "string" }, to: { type: "string" } },
            required: ["from", "to"],
          },
        },
        summary: { type: "string" },
      },
      required: ["moves"],
    },
  },
  {
    name: "app_copy_duplicate_entry",
    description: "Clone a synced entry (or latest pending patch) to a new path, with optional find/replace transforms applied during copy.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        find: { type: "string" },
        replace: { type: "string" },
        summary: { type: "string" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "app_transform_json",
    description: "Structured JSON editor for synced .json/.mcmeta files using dot-path notation (e.g. header.name, modules[0].version). Supports get, set, delete, merge, push_array.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        op: { type: "string", enum: ["get", "set", "delete", "merge", "push_array"] },
        json_path: { type: "string", description: "Dot-path, e.g. header.version" },
        value_json: { type: "string", description: "JSON-encoded value for set/merge/push_array (falls back to raw string if not valid JSON)" },
        summary: { type: "string" },
      },
      required: ["path", "op"],
    },
  },
  {
    name: "app_transform_xml",
    description: "Flexible XML editor for synced XML files (AndroidManifest, strings, colors, styles, layouts): add_node, remove_node, replace_tag_attr, set_element_text.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        op: { type: "string", enum: ["add_node", "remove_node", "replace_tag_attr", "set_element_text"] },
        parent_tag: { type: "string", description: "For add_node, e.g. 'application', 'manifest', 'resources'" },
        node_xml: { type: "string", description: "Raw XML snippet to insert for add_node" },
        tag: { type: "string", description: "Target tag name for remove/replace_tag_attr/set_element_text" },
        match_attr: { type: "string", description: "Optional attribute filter, e.g. android:name=\"foo\" or name=\"app_name\"" },
        attr_name: { type: "string" },
        attr_value: { type: "string" },
        text: { type: "string", description: "New inner text for set_element_text" },
        summary: { type: "string" },
      },
      required: ["path", "op"],
    },
  },
  {
    name: "app_transform_properties",
    description: "Add, update, delete, or read key=value pairs in .properties, .env, .ini, .cfg, or gradle.properties files while preserving comments and blank lines.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        set: { type: "object", description: "Object of { key: value } pairs to set/update" },
        delete_keys: { type: "array", items: { type: "string" } },
        summary: { type: "string" },
      },
      required: ["path"],
    },
  },
  {
    name: "app_patch_smali_method",
    description: "Surgically patch a .smali method by signature substring: replace_body, inject_start, inject_before_return, force_return_true, force_return_false, or force_return_void.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        method_selector: { type: "string", description: "Method name or signature substring, e.g. 'checkKey(' or 'isPremium()Z'" },
        mode: { type: "string", enum: ["replace_body", "inject_start", "inject_before_return", "force_return_true", "force_return_false", "force_return_void"] },
        code: { type: "string", description: "Smali instructions for replace_body / inject_start / inject_before_return" },
        summary: { type: "string" },
      },
      required: ["path", "method_selector", "mode"],
    },
  },
  {
    name: "app_hex_patch",
    description: "Binary hex patcher for synced files (or provided base64). Patch bytes at exact offset OR replace all/first occurrences of a hex byte pattern (e.g. 'DE AD BE EF' -> '00 00 00 00').",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        base64_input: { type: "string", description: "Optional raw base64 input if file isn't cached" },
        offset: { type: "number", description: "Exact byte offset to overwrite" },
        write_hex: { type: "string", description: "Hex bytes to write at offset" },
        find_hex: { type: "string", description: "Hex byte pattern to search for" },
        replace_hex: { type: "string", description: "Replacement hex bytes (must match length of find_hex)" },
        replace_all: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["path"],
    },
  },
  {
    name: "app_remake_entry",
    description: "Completely rebuild/remake an existing synced file with new content, automatically saving a backup to nexus_backups/<path>.bak (optional), running auto_fix, validating, and returning a line diff.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        new_content: { type: "string" },
        backup_original: { type: "boolean", description: "Default true" },
        auto_fix: { type: "boolean", description: "Default true" },
        summary: { type: "string" },
      },
      required: ["path", "new_content"],
    },
  },
  {
    name: "app_repackage_rename_id",
    description: "Refactor/rename a package ID (e.g. com.old.app -> com.new.app, including slash paths com/old/app -> com/new/app for Smali) across all synced text files in one atomic patch batch.",
    inputSchema: {
      type: "object",
      properties: {
        old_id: { type: "string" },
        new_id: { type: "string" },
        paths: { type: "array", items: { type: "string" }, description: "Optional subset; omit to scan all synced files" },
        dry_run: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["old_id", "new_id"],
    },
  },
  {
    name: "app_manage_manifest_components",
    description: "High-level AndroidManifest.xml customizer (plain XML): set package, versionCode, versionName, label, debuggable, usesCleartextTraffic, add/remove permissions, meta-data, and component stubs.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Default AndroidManifest.xml" },
        package_name: { type: "string" },
        version_code: { type: "string" },
        version_name: { type: "string" },
        app_label: { type: "string" },
        debuggable: { type: "boolean" },
        uses_cleartext_traffic: { type: "boolean" },
        add_permissions: { type: "array", items: { type: "string" } },
        remove_permissions: { type: "array", items: { type: "string" } },
        add_meta_data: { type: "array", items: { type: "object", properties: { name: { type: "string" }, value: { type: "string" } }, required: ["name", "value"] } },
        summary: { type: "string" },
      },
    },
  },
  {
    name: "app_strip_signatures",
    description: "Detect APK signature files in session.json (META-INF/*.RSA, *.DSA, *.EC, *.SF, MANIFEST.MF) and queue delete patches so the modified APK can be cleanly re-signed.",
    inputSchema: { type: "object", properties: { dry_run: { type: "boolean" } } },
  },
  {
    name: "app_manage_patches",
    description: "List, filter, remove (by id or path), or compact/deduplicate pending patches in patches.json.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "remove_by_id", "remove_by_path", "compact"] },
        id: { type: "string" },
        path: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "app_batch_queue_ops",
    description: "Execute multiple heterogeneous operations (add, replace, delete, rename, copy, edit_text, regex_replace) in a single atomic batch with validation.",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        ops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["add", "replace", "delete", "rename", "copy", "edit_text", "regex_replace"] },
              path: { type: "string" },
              new_path: { type: "string" },
              content: { type: "string" },
              encoding: { type: "string", enum: ["utf8", "base64"] },
              find: { type: "string" },
              replace: { type: "string" },
              flags: { type: "string" },
              replace_all: { type: "boolean" },
            },
            required: ["op", "path"],
          },
        },
      },
      required: ["ops"],
    },
  },
  {
    name: "github_edit_file",
    description: "Read, surgically edit (find/replace, regex, line range, prepend/append, or full overwrite), validate, and commit a file in a non-Studio GitHub repo in one call.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        path: { type: "string" },
        branch: { type: "string" },
        find: { type: "string" },
        replace: { type: "string" },
        is_regex: { type: "boolean" },
        flags: { type: "string" },
        replace_all: { type: "boolean" },
        prepend: { type: "string" },
        append: { type: "string" },
        new_content: { type: "string", description: "Full file overwrite/remake" },
        message: { type: "string" },
        token: { type: "string" },
      },
      required: ["repo", "path"],
    },
  },
  {
    name: "github_get_build_logs",
    description: "Fetch GitHub Actions run jobs, step results, and error log snippet for a workflow run (defaults to the latest failed run).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        run_id: { type: "number" },
        job_id: { type: "number" },
        tail_chars: { type: "number", description: "Default 10000" },
        token: { type: "string" },
      },
      required: ["repo"],
    },
  },
  // ---------- v5.1 Static Offset Finder & Binary Inspector Tools ----------
  {
    name: "app_find_hex_offset",
    description: "Offset Finder (AOB / hex signature): find all byte offsets matching a hex byte pattern with wildcard support ('??' or '?'), e.g. '50 4B ?? 04'. Returns decimal offset, hex address (0x...), matched bytes, and surrounding context.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string", description: "Optional raw text or base64 content" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        pattern: { type: "string", description: "Hex / AOB pattern, e.g. 'DE AD ?? EF'" },
        start_offset: { type: "string", description: "Decimal or 0x... hex, default 0" },
        limit: { type: "number", description: "Default 100" },
      },
      required: ["pattern"],
    },
  },
  {
    name: "app_find_string_offset",
    description: "Find exact BYTE offsets of a string inside a synced file or binary payload across utf8, ascii, utf16le, or utf16be encodings (returns decimal + 0x... hex offsets).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"], description: "Input file encoding" },
        query: { type: "string", description: "String to locate" },
        string_encoding: { type: "string", enum: ["utf8", "ascii", "utf16le", "utf16be"], description: "Encoding to search for, default utf8" },
        case_sensitive: { type: "boolean", description: "Default true" },
        limit: { type: "number", description: "Default 100" },
      },
      required: ["query"],
    },
  },
  {
    name: "app_find_value_offset",
    description: "Search for exact numeric values (int8, uint8, int16, uint16, int32, uint32, float32, float64) in little-endian or big-endian byte order and return all matching byte offsets.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        value: { type: "number" },
        data_type: { type: "string", enum: ["int8", "uint8", "int16", "uint16", "int32", "uint32", "float32", "float64"] },
        endian: { type: "string", enum: ["le", "be"], description: "Default le" },
        limit: { type: "number", description: "Default 100" },
      },
      required: ["value", "data_type"],
    },
  },
  {
    name: "app_read_at_offset",
    description: "Data Inspector: read bytes at a specific byte offset (decimal or 0x...) and decode simultaneously as hex, ASCII, int8/16/32/64, uint8/16/32/64, and float32/64 (both LE & BE).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        offset: { type: "string", description: "Decimal or 0x... hex offset" },
      },
      required: ["offset"],
    },
  },
  {
    name: "app_convert_offset",
    description: "Convert and compute offsets: decimal <-> hex (0x...), base-relative delta (offset - base), distance between two offsets, and alignment (4/8/16/4096 bytes).",
    inputSchema: {
      type: "object",
      properties: {
        offset: { type: "string", description: "Decimal or 0x... hex" },
        base: { type: "string", description: "Optional base address/offset" },
        other_offset: { type: "string", description: "Optional second offset to compute delta/distance" },
        alignment: { type: "number", description: "Default 16" },
      },
      required: ["offset"],
    },
  },
  {
    name: "app_diff_binary_offsets",
    description: "Compare two binary/base64/text payloads byte-by-byte and list all changed offset ranges (start, end, length, old_hex, new_hex).",
    inputSchema: {
      type: "object",
      properties: {
        original_content: { type: "string" },
        modified_content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"], description: "Default base64" },
        max_ranges: { type: "number", description: "Default 100" },
      },
      required: ["original_content", "modified_content"],
    },
  },
  {
    name: "app_parse_file_headers",
    description: "Detect binary file format via magic bytes (ELF, DEX, ZIP/APK/JAR, AXML, ARSC, Java Class, WASM, PNG, JPEG, PDF, GZIP) and extract key header offsets & section metadata.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
      },
    },
  },
  {
    name: "app_find_pointer_refs",
    description: "Scan a binary file/buffer for 32-bit or 64-bit little-endian/big-endian integer values referencing a target offset/address (optionally adjusted by base_address).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        target_offset: { type: "string", description: "Decimal or 0x... hex target offset" },
        base_address: { type: "string", description: "Optional base address added to target_offset" },
        width: { type: "number", enum: [32, 64], description: "Default 32" },
        endian: { type: "string", enum: ["le", "be"], description: "Default le" },
        limit: { type: "number", description: "Default 100" },
      },
      required: ["target_offset"],
    },
  },
  {
    name: "app_generate_aob_signature",
    description: "Generate a hex AOB signature starting at a specific byte offset in a file and automatically verify how many times it matches (uniqueness check).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["utf8", "base64"] },
        offset: { type: "string", description: "Start offset (decimal or 0x...)" },
        length: { type: "number", description: "Signature length in bytes, default 16 (min 4, max 64)" },
      },
      required: ["offset"],
    },
  },
  // ---------- v5.2 Android NDK / .so Project & ABI Manager Tools ----------
  {
    name: "app_inspect_native_libs",
    description: "List all native shared libraries (lib/<abi>/*.so) in session.json, summarize ABIs (arm64-v8a, armeabi-v7a, x86_64, x86), and check duplicate/missing ABI coverage.",
    inputSchema: { type: "object", properties: { abi_filter: { type: "string", description: "Optional ABI filter, e.g. arm64-v8a" } } },
  },
  {
    name: "app_manage_native_libs",
    description: "Manage lib/<abi>/*.so entries in the APK/ZIP patch queue: add/replace a base64 .so file (validates ELF magic & ABI mismatch), delete a single library, or strip an entire ABI directory (e.g. x86/x86_64).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add_so", "replace_so", "delete_so", "delete_abi"] },
        abi: { type: "string", description: "e.g. arm64-v8a, armeabi-v7a, x86_64, x86" },
        lib_name: { type: "string", description: "e.g. libnative.so or native" },
        content_base64: { type: "string", description: "Base64-encoded ELF .so bytes (for add_so / replace_so)" },
        allow_non_elf: { type: "boolean" },
        summary: { type: "string" },
      },
      required: ["action"],
    },
  },
  {
    name: "app_check_so_elf",
    description: "Validate an ELF .so binary (synced or base64): verify ELF magic, 32/64-bit class, endianness, machine arch, and check whether its arch matches the target lib/<abi>/ folder.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["base64", "utf8"], description: "Default base64" },
        expected_abi: { type: "string", description: "Optional ABI to validate against, e.g. arm64-v8a" },
      },
    },
  },
  {
    name: "app_create_ndk_project",
    description: "Scaffold a complete standard Android NDK CMake + JNI C++ project (.github/workflows/build.yml, CMakeLists.txt, native .cpp, NativeBridge.java) to compile real .so libraries via GitHub Actions OR queue into workspace patches.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name" },
        package_name: { type: "string", description: "Java package name, e.g. com.nexus.nativeapp" },
        lib_name: { type: "string", description: "Library base name without lib/.so, e.g. native" },
        abis: { type: "array", items: { type: "string" }, description: "Default ['arm64-v8a','armeabi-v7a','x86_64']" },
        target_repo: { type: "string", description: "Optional non-Studio owner/repo to push directly to" },
        queue_as_patch: { type: "boolean" },
      },
    },
  },
  {
    name: "app_queue_surgical_patch",
    description: "PREFERRED tool for editing large files (1MB-50MB+) or adding menus/code WITHOUT downloading, truncating, or overwriting the whole file. Queues an exact in-place surgical operation executed on the REAL full file inside the APK on Android (replace_text, regex_replace, insert_before, insert_after, prepend, append, edit_lines).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target entry path inside APK/ZIP" },
        action: { type: "string", enum: ["replace_text", "regex_replace", "insert_before", "insert_after", "prepend", "append", "edit_lines"] },
        find: { type: "string", description: "Exact anchor text or regex pattern (required for replace_text/regex_replace/insert_before/insert_after)" },
        content: { type: "string", description: "Code/menu/text to insert or replacement text" },
        replace_all: { type: "boolean", description: "Default false" },
        flags: { type: "string", description: "Regex flags, e.g. 'g' or 'gi'" },
        start_line: { type: "number", description: "1-indexed line for edit_lines" },
        end_line: { type: "number", description: "Inclusive end line for edit_lines" },
        summary: { type: "string" },
      },
      required: ["path", "action"],
    },
  },
  {
    name: "app_generate_jni_stub",
    description: "Generate matching Java native method declaration and C++ JNIEXPORT/JNICALL stub for a standard Android NDK library.",
    inputSchema: {
      type: "object",
      properties: {
        package_name: { type: "string" },
        class_name: { type: "string" },
        method_name: { type: "string" },
        return_type: { type: "string", enum: ["void", "boolean", "int", "long", "float", "double", "String"] },
        params: {
          type: "array",
          items: {
            type: "object",
            properties: {
              type: { type: "string" },
              name: { type: "string" },
            },
            required: ["type", "name"],
          },
        },
      },
      required: ["package_name", "class_name", "method_name"],
    },
  },
];

// ---------- Tool Execution ----------
async function runTool(name, args, env) {
  if (name === "ping") {
    return JSON.stringify({ ok: true, service: "nexus-studio-mcp", version: VERSION, github_token_configured: Boolean(env.GITHUB_TOKEN), tools_count: TOOLS.length }, null, 2);
  }

  if (name === "app_get_session") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) return JSON.stringify({ ok: false, workspace_repo: ws, message: "Chưa có file nào được đồng bộ từ app." }, null, 2);
    const filter = String(args.filter || "").toLowerCase();
    const limit = Math.min(Number(args.limit) || 150, 500);
    const all = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    const matched = filter ? all.filter(e => String(e).toLowerCase().includes(filter)) : all;
    const [patches, reqs] = await Promise.all([ghGetJsonFile(ws, "patches.json", env), ghGetJsonFile(ws, "requests.json", env)]);
    return JSON.stringify({
      ok: true, workspace_repo: ws,
      file_name: sess.data.fileName, file_size: sess.data.fileSize, updated_at: sess.data.updatedAt,
      entry_count: sess.data.entryCount, counts: sess.data.counts,
      synced_entries: sess.data.syncedEntries || [],
      pending_patches: (patches?.data?.patches || []).length,
      pending_read_requests: reqs?.data?.paths || [],
      entries_matched: matched.length, entries_sample: matched.slice(0, limit),
    }, null, 2);
  }

  if (name === "app_search_entries") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) return JSON.stringify({ ok: false, message: "Chưa có session từ app." }, null, 2);
    const all = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    let re;
    try { re = new RegExp(args.pattern, "i"); } catch (_) { re = new RegExp(String(args.pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
    const hits = all.filter(e => re.test(String(e))).slice(0, Math.min(Number(args.limit) || 200, 500));
    return JSON.stringify({ ok: true, file_name: sess.data.fileName, total_matches: hits.length, matches: hits }, null, 2);
  }

  if (name === "app_read_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const p = safeEntryKey(args.path);
    const content = await ghGetTextFile(ws, `files/${p}`, env);
    if (content !== null) { const isTrunc = content.length > 60000; return JSON.stringify({ ok: true, path: p, source: "synced_cache", original_length: content.length, truncated: isTrunc, warning: isTrunc ? "FILE LỚN ĐÃ BỊ CẮT KHI ĐỌC (60k chars). TUYỆT ĐỐI KHÔNG dùng action=replace ghi đè cả file! Hãy dùng app_queue_surgical_patch (insert_before/insert_after/replace_text/append/prepend)." : null, content: content.slice(0, 60000) }, null, 2); }
    const existing = await ghGetJsonFile(ws, "requests.json", env);
    const paths = new Set(existing?.data?.paths || []);
    paths.add(p);
    await ghPutFilesAtomic(ws, [{ path: "requests.json", content: JSON.stringify({ paths: [...paths], updatedAt: new Date().toISOString() }, null, 2) }], `Request entry: ${p}`, env);
    return JSON.stringify({ ok: false, queued: true, path: p, message: `Đã yêu cầu app tải '${p}'. Bảo người dùng bấm 'Đồng bộ' trong app rồi gọi lại.` }, null, 2);
  }

  if (name === "app_inspect_manifest") {
    const ws = await ensureWorkspaceRepo(env);
    const txt = await ghGetTextFile(ws, "files/AndroidManifest.xml", env);
    if (!txt) return JSON.stringify({ ok: false, message: "Chưa có AndroidManifest.xml được đồng bộ." }, null, 2);
    const isBinaryDecoded = txt.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML");
    const foundPerms = [...new Set((txt.match(/android\.permission\.[A-Z0-9_]+/g) || []))];
    const common = [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.INTERNET",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      "android.permission.MANAGE_EXTERNAL_STORAGE",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.POST_NOTIFICATIONS",
    ];
    return JSON.stringify({
      ok: true,
      format: isBinaryDecoded ? "decoded_binary_axml" : "plain_xml",
      found_permissions: foundPerms,
      missing_common_permissions: common.filter(p => !foundPerms.includes(p)),
      preview: txt.slice(0, 4000),
    }, null, 2);
  }

  if (name === "app_edit_text_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const p = safeEntryKey(args.path);
    const orig = await ghGetTextFile(ws, `files/${p}`, env);
    if (orig === null) return JSON.stringify({ ok: false, message: `Chưa có '${p}' trong cache. Gọi app_read_entry('${p}') trước.` }, null, 2);
    let updated = orig;
    if (args.find !== undefined) {
      updated = args.replace_all ? updated.split(args.find).join(args.replace ?? "") : updated.replace(args.find, args.replace ?? "");
    }
    if (args.prepend) updated = args.prepend + updated;
    if (args.append) updated = updated + args.append;
    if (updated === orig) return JSON.stringify({ ok: false, message: "Nội dung không thay đổi (không tìm thấy chuỗi 'find')." }, null, 2);
    const validation = validateCode(p, updated);
    const q = await appendPatches(env, [{ path: p, action: "replace", encoding: "utf8", content: updated }], args.summary || `Edit ${p}`);
    return JSON.stringify({ ok: true, path: p, changed_bytes: updated.length - orig.length, validation, queued_total: q.total }, null, 2);
  }

  if (name === "app_add_permission") {
    const ws = await ensureWorkspaceRepo(env);
    const perms = (args.permissions || []).map(p => p.startsWith("android.permission.") ? p : `android.permission.${p}`);
    const txt = await ghGetTextFile(ws, "files/AndroidManifest.xml", env);
    if (txt && !txt.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML") && /<manifest/i.test(txt)) {
      let updated = txt;
      const added = [];
      for (const perm of perms) {
        if (!updated.includes(perm)) {
          updated = updated.replace(/(<manifest[^>]*>)/i, `$1\n    <uses-permission android:name="${perm}" />`);
          added.push(perm);
        }
      }
      const q = await appendPatches(env, [{ path: "AndroidManifest.xml", action: "replace", encoding: "utf8", content: updated }], `Add permissions: ${added.join(", ")}`);
      return JSON.stringify({ ok: true, mode: "patched_plain_xml", added, queued_total: q.total }, null, 2);
    }
    const snippet = perms.map(p => `    <uses-permission android:name="${p}" />`).join("\n");
    const q = await appendPatches(env, [{
      path: "nexus_patches/added_permissions.xml",
      action: "add",
      encoding: "utf8",
      content: `<!-- Required permissions for APK rebuild (original manifest is binary AXML) -->\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n${snippet}\n</manifest>\n`,
    }], `Record permissions (${perms.length})`);
    return JSON.stringify({
      ok: true,
      mode: "axml_safe_note",
      message: "AndroidManifest.xml gốc là binary AXML nên không ghi đè text thô (tránh hỏng APK). Đã xếp file nexus_patches/added_permissions.xml vào hàng vá để dùng khi decompile/rebuild bằng apktool hoặc Gradle.",
      permissions: perms,
      queued_total: q.total,
    }, null, 2);
  }

  if (name === "app_generate_gui_key_module") {
    const files = buildGuiKeyModule(
      args.package_name || "com.nexus.modmenu",
      args.title || "Nexus ModMenu",
      args.valid_keys || ["NEXUS-DEMO-2026"],
      args.tabs || ["Main", "Visual", "Config"]
    );
    let pushed = null, queued = null;
    if (args.target_repo) {
      if (isProtectedStudioRepo(args.target_repo, env)) throw new Error("Không đẩy GUI/Key module đè lên repo Studio MyMCMod. Hãy dùng github_create_repo tạo repo riêng.");
      pushed = await ghPutFilesAtomic(args.target_repo, files, `feat: add GUI/Key overlay module (${args.title || "ModMenu"})`, env);
    }
    if (args.queue_as_patch || !args.target_repo) {
      queued = await appendPatches(env, files.map(f => ({ path: `nexus_gui_key/${f.path}`, action: "add", encoding: "utf8", content: f.content })), `Add GUI/Key module: ${args.title || "ModMenu"}`);
    }
    return JSON.stringify({ ok: true, files_generated: files.map(f => f.path), pushed, queued_total: queued?.total || 0 }, null, 2);
  }

  if (name === "app_queue_patch") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    const incoming = Array.isArray(args.patches) ? args.patches : [];
    for (const pt of incoming) {
      if ((pt.action || "replace") === "replace" && pt.encoding !== "base64" && !pt.allow_shrink) {
        const cleanP = safeEntryKey(pt.path);
        const origText = await ghGetTextFile(ws, `files/${cleanP}`, env);
        const newLen = String(pt.content || "").length;
        if (origText && origText.length > 4096 && newLen < origText.length * 0.75) {
          throw new Error(`CHẶN AN TOÀN (ANTI-SHRINK) trên '${cleanP}': patch replace (${newLen} bytes) nhỏ hơn >25% bản gốc (${origText.length} bytes). Hãy dùng app_queue_surgical_patch để sửa trực tiếp vào file gốc trên Android!`);
        }
      }
    }
    const q = await appendPatches(env, incoming, args.summary);
    return JSON.stringify({ ok: true, workspace_repo: q.ws, queued_count: q.added.length, total_pending: q.total }, null, 2);
  }

  if (name === "app_clear_session") {
    const ws = await ensureWorkspaceRepo(env);
    const files = [];
    if (args.clear_patches !== false) files.push({ path: "patches.json", content: JSON.stringify({ patches: [], updatedAt: new Date().toISOString() }, null, 2) });
    if (args.clear_requests !== false) files.push({ path: "requests.json", content: JSON.stringify({ paths: [], updatedAt: new Date().toISOString() }, null, 2) });
    await ghPutFilesAtomic(ws, files, "Clear workspace queues", env);
    return JSON.stringify({ ok: true, workspace_repo: ws, cleared: files.map(f => f.path) }, null, 2);
  }

  if (name === "github_list_repos") {
    const r = await fetch("https://api.github.com/user/repos?per_page=50&sort=updated", { headers: ghHeaders(env, args.token) });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
    const repos = await r.json();
    return JSON.stringify(repos.map(x => ({ full_name: x.full_name, default_branch: x.default_branch, private: x.private, updated_at: x.updated_at })), null, 2);
  }

  if (name === "github_create_repo") {
    const h = ghHeaders(env);
    const cleanName = String(args.name || "").trim().replace(/[^a-zA-Z0-9._-]/g, "-");
    if (!cleanName || cleanName.toLowerCase() === DEFAULT_STUDIO_REPO_KEYWORD) throw new Error("Tên repo không hợp lệ hoặc trùng repo Studio MyMCMod.");
    const r = await fetch("https://api.github.com/user/repos", { method: "POST", headers: h, body: JSON.stringify({ name: cleanName, description: args.description || "Created via Nexus MCP v4", private: Boolean(args.private), auto_init: true }) });
    if (!r.ok) throw new Error(`Create repo HTTP ${r.status}: ${await r.text()}`);
    const created = await r.json();
    let seeded = null;
    if (args.template) {
      await new Promise(res => setTimeout(res, 1200));
      const files = getBuildTemplate(args.template, cleanName, args.package_name || `com.nexus.${cleanName.toLowerCase().replace(/[^a-z0-9]/g, "") || "app"}`);
      seeded = await ghPutFilesAtomic(created.full_name, files, `init: ${args.template} template`, env, created.default_branch || "main");
    }
    return JSON.stringify({ ok: true, full_name: created.full_name, html_url: created.html_url, template_applied: args.template || null, seeded }, null, 2);
  }

  if (name === "github_init_build_template") {
    if (isProtectedStudioRepo(args.repo, env)) throw new Error("Không khởi tạo template đè lên Studio MyMCMod.");
    const files = getBuildTemplate(args.template, args.name || args.repo.split("/")[1], args.package_name);
    return JSON.stringify({ ...(await ghPutFilesAtomic(args.repo, files, `init: ${args.template}`, env, args.branch || "main")), template: args.template }, null, 2);
  }

  if (name === "github_search_repo_files") {
    const h = ghHeaders(env);
    const br = args.branch || "main";
    const r = await fetch(`https://api.github.com/repos/${args.repo}/git/trees/${encodeURIComponent(br)}?recursive=1`, { headers: h });
    if (!r.ok) throw new Error(`Tree HTTP ${r.status}`);
    const data = await r.json();
    let paths = (data.tree || []).filter(t => t.type === "blob").map(t => t.path);
    if (args.pattern) {
      let re; try { re = new RegExp(args.pattern, "i"); } catch (_) { re = new RegExp(String(args.pattern).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
      paths = paths.filter(p => re.test(p));
    }
    return JSON.stringify({ ok: true, count: paths.length, files: paths.slice(0, 300) }, null, 2);
  }

  if (name === "github_list_files") {
    const ref = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : "";
    const p = (args.path || "").replace(/^\/+/, "");
    const r = await fetch(`https://api.github.com/repos/${args.repo}/contents/${p}${ref}`, { headers: ghHeaders(env, args.token) });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
    const arr = Array.isArray(await r.clone().json()) ? await r.json() : [await r.json()];
    return JSON.stringify(arr.map(x => ({ name: x.name, path: x.path, type: x.type, size: x.size })), null, 2);
  }

  if (name === "github_read_file") {
    const text = await ghGetTextFile(args.repo, args.path, env, args.branch || "main", args.token);
    if (text === null) throw new Error(`Không tìm thấy ${args.path}`);
    return text;
  }

  if (name === "github_push_atomic") {
    if (isProtectedStudioRepo(args.repo, env) && !args.allow_studio_overwrite) {
      throw new Error(`BỊ CHẶN AN TOÀN: '${args.repo}' là repo Nexus AI Studio. Tạo repo mới bằng github_create_repo hoặc đặt allow_studio_overwrite=true.`);
    }
    return JSON.stringify(await ghPutFilesAtomic(args.repo, args.files || [], args.message, env, args.branch || "main", args.token, args.delete_paths || []), null, 2);
  }

  if (name === "github_get_build_status") {
    const h = ghHeaders(env, args.token);
    const limit = Math.min(Number(args.limit) || 5, 10);
    const r = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs?per_page=${limit}`, { headers: h });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
    const data = await r.json();
    const out = [];
    for (const run of (data.workflow_runs || []).slice(0, limit)) {
      const [jr, ar] = await Promise.all([
        fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${run.id}/jobs`, { headers: h }),
        fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${run.id}/artifacts`, { headers: h }),
      ]);
      const failedSteps = [];
      if (jr.ok) for (const j of (await jr.json()).jobs || []) for (const st of j.steps || []) if (st.conclusion === "failure") failedSteps.push(`${j.name} -> ${st.name}`);
      const artifacts = ar.ok ? ((await ar.json()).artifacts || []).map(a => ({ name: a.name, size_bytes: a.size_in_bytes, expired: a.expired })) : [];
      out.push({ id: run.id, name: run.name, run_number: run.run_number, status: run.status, conclusion: run.conclusion, branch: run.head_branch, url: run.html_url, failed_steps: failedSteps, artifacts });
    }
    return JSON.stringify(out, null, 2);
  }

  if (name === "github_trigger_build") {
    const r = await fetch(`https://api.github.com/repos/${args.repo}/actions/workflows/${args.workflow}/dispatches`, {
      method: "POST", headers: ghHeaders(env, args.token), body: JSON.stringify({ ref: args.branch || "main" }),
    });
    if (r.status === 204) return JSON.stringify({ ok: true, triggered: args.workflow, branch: args.branch || "main" });
    throw new Error(`Trigger HTTP ${r.status}: ${await r.text()}`);
  }

  if (name === "validate_code") return JSON.stringify(validateCode(args.filename, args.code), null, 2);
  if (name === "auto_fix_code") return JSON.stringify(autoFixCode(args.filename, args.code), null, 2);
  if (name === "fetch_url_text") {
    const target = String(args.url || "");
    if (!target.startsWith("https://")) throw new Error("Chỉ hỗ trợ https://");
    const r = await fetch(target, { headers: { "User-Agent": "Nexus-MCP-Worker/5.0" } });
    const raw = await r.text();
    return `HTTP ${r.status}\n\n${raw.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 12000)}`;
  }

  if (name === "app_generate_svg_asset") {
    const fmt = args.format || (String(args.filename || "").toLowerCase().endsWith(".xml") ? "android_vector" : "svg");
    const w = Math.max(16, Math.min(Number(args.width) || 256, 2048));
    const h = Math.max(16, Math.min(Number(args.height) || 256, 2048));
    const fg = /^#[0-9a-fA-F]{3,8}$/.test(args.primary_color || "") ? args.primary_color : "#10b981";
    const bg = /^#[0-9a-fA-F]{3,8}$/.test(args.bg_color || "") ? args.bg_color : "#111317";
    const lbl = String(args.label || "N").replace(/[<>&"']/g, "").slice(0, 12);
    const outPath = safeEntryKey(args.filename || (fmt === "android_vector" ? "res/drawable/ic_nexus.xml" : "assets/nexus_icon.svg"));

    const content = fmt === "android_vector"
      ? `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="${w}dp"\n    android:height="${h}dp"\n    android:viewportWidth="24"\n    android:viewportHeight="24">\n    <path android:fillColor="${bg}" android:pathData="M4,0h16a4,4 0 0,1 4,4v16a4,4 0 0,1 -4,4H4a4,4 0 0,1 -4,-4V4A4,4 0 0,1 4,0z"/>\n    <path android:fillColor="${fg}" android:pathData="M7,17V7h2.4l5.2,6.4V7H17v10h-2.4l-5.2,-6.4V17H7z"/>\n</vector>\n`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n  <rect width="${w}" height="${h}" rx="${Math.round(Math.min(w, h) * 0.2)}" fill="${bg}"/>\n  <rect x="6" y="6" width="${w - 12}" height="${h - 12}" rx="${Math.round(Math.min(w, h) * 0.16)}" fill="none" stroke="${fg}" stroke-width="4"/>\n  <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="${fg}" font-family="system-ui,sans-serif" font-weight="800" font-size="${Math.round(Math.min(w, h) * (lbl.length > 3 ? 0.16 : 0.36))}">${lbl}</text>\n</svg>\n`;

    let pushed = null, queued = null;
    if (args.target_repo) {
      if (isProtectedStudioRepo(args.target_repo, env)) throw new Error("Không đẩy asset đè lên Studio MyMCMod.");
      pushed = await ghPutFilesAtomic(args.target_repo, [{ path: outPath, content }], `feat: add ${outPath}`, env);
    }
    if (args.queue_as_patch || !args.target_repo) {
      queued = await appendPatches(env, [{ path: outPath, action: "add", encoding: "utf8", content }], `Add generated asset ${outPath}`);
    }
    return JSON.stringify({ ok: true, format: fmt, path: outPath, bytes: content.length, pushed, queued_total: queued?.total || 0 }, null, 2);
  }

  if (name === "app_add_string_resource" || name === "app_add_color_resource") {
    const isStr = name === "app_add_string_resource";
    const tag = isStr ? "string" : "color";
    const targetPath = safeEntryKey(args.path || (isStr ? "res/values/strings.xml" : "res/values/colors.xml"));
    const ws = await ensureWorkspaceRepo(env);
    let xml = await ghGetTextFile(ws, `files/${targetPath}`, env);
    if (!xml || xml.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML") || !/<resources/i.test(xml)) {
      xml = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n`;
    }
    const updatedNames = [];
    for (const item of (args.entries || [])) {
      const k = String(item.name || "").replace(/[^a-zA-Z0-9_]/g, "_");
      const v = String(item.value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      if (!k) continue;
      const re = new RegExp(`<${tag}\\s+name="${k}">[\\s\\S]*?<\\/${tag}>`);
      const line = `    <${tag} name="${k}">${v}</${tag}>`;
      if (re.test(xml)) xml = xml.replace(re, line);
      else xml = xml.replace(/<\/resources>/i, `${line}\n</resources>`);
      updatedNames.push(k);
    }
    const q = await appendPatches(env, [{ path: targetPath, action: "replace", encoding: "utf8", content: xml }], `Update ${updatedNames.length} ${tag} resource(s)`);
    return JSON.stringify({ ok: true, path: targetPath, updated: updatedNames, queued_total: q.total }, null, 2);
  }

  if (name === "app_dump_strings") {
    let source = args.text !== undefined ? String(args.text) : null;
    if (source === null && args.path) {
      const ws = await ensureWorkspaceRepo(env);
      source = await ghGetTextFile(ws, `files/${safeEntryKey(args.path)}`, env);
      if (source === null) return JSON.stringify({ ok: false, message: `Chưa có '${args.path}' trong cache. Gọi app_read_entry trước.` }, null, 2);
    }
    if (source === null) throw new Error("Cần truyền 'path' hoặc 'text'.");
    const minLen = Math.max(2, Number(args.min_length) || 4);
    const limit = Math.min(Number(args.limit) || 200, 500);
    const re = new RegExp(`[\\x20-\\x7E\\u00C0-\\u1EF9]{${minLen},}`, "g");
    const hits = [];
    let m;
    while ((m = re.exec(source)) !== null && hits.length < limit) {
      const val = m[0].trim();
      if (val.length >= minLen) hits.push({ char_offset: m.index, value: val.slice(0, 160) });
    }
    return JSON.stringify({ ok: true, count: hits.length, strings: hits }, null, 2);
  }

  if (name === "app_file_checksum") {
    let source = args.text !== undefined ? String(args.text) : null;
    if (source === null && args.path) {
      const ws = await ensureWorkspaceRepo(env);
      source = await ghGetTextFile(ws, `files/${safeEntryKey(args.path)}`, env);
      if (source === null) return JSON.stringify({ ok: false, message: `Chưa có '${args.path}' trong cache.` }, null, 2);
    }
    if (source === null) throw new Error("Cần truyền 'path' hoặc 'text'.");
    const bytes = new TextEncoder().encode(source);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
    return JSON.stringify({ ok: true, bytes: bytes.length, lines: source.split(/\r?\n/).length, sha256 }, null, 2);
  }

  if (name === "app_diff_entries") {
    const a = String(args.original || "").split(/\r?\n/);
    const b = String(args.modified || "").split(/\r?\n/);
    const maxL = Math.min(Number(args.max_lines) || 120, 400);
    const diffs = [];
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n && diffs.length < maxL; i++) {
      if (a[i] !== b[i]) {
        if (a[i] !== undefined) diffs.push(`- L${i + 1}: ${a[i]}`);
        if (b[i] !== undefined) diffs.push(`+ L${i + 1}: ${b[i]}`);
      }
    }
    return JSON.stringify({ ok: true, changed_lines: diffs.length, diff: diffs }, null, 2);
  }

  if (name === "app_batch_replace") {
    const ws = await ensureWorkspaceRepo(env);
    const patches = [];
    const skipped = [];
    for (const rawPath of (args.paths || []).slice(0, 20)) {
      const p = safeEntryKey(rawPath);
      const orig = await ghGetTextFile(ws, `files/${p}`, env);
      if (orig === null) { skipped.push({ path: p, reason: "not_cached" }); continue; }
      const next = orig.split(args.find).join(args.replace ?? "");
      if (next !== orig) patches.push({ path: p, action: "replace", encoding: "utf8", content: next });
      else skipped.push({ path: p, reason: "no_match" });
    }
    let queued = null;
    if (patches.length) queued = await appendPatches(env, patches, args.summary || `Batch replace in ${patches.length} file(s)`);
    return JSON.stringify({ ok: true, modified: patches.map(p => p.path), skipped, queued_total: queued?.total || 0 }, null, 2);
  }

  if (name === "app_inspect_archive_structure") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) return JSON.stringify({ ok: false, message: "Chưa có session từ app." }, null, 2);
    const entries = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    const byExt = {};
    const byTopDir = {};
    for (const e of entries) {
      const s = String(e);
      const top = s.includes("/") ? s.split("/")[0] : "(root)";
      byTopDir[top] = (byTopDir[top] || 0) + 1;
      const base = s.split("/").pop();
      const ext = base.includes(".") ? "." + base.split(".").pop().toLowerCase() : "(no-ext)";
      byExt[ext] = (byExt[ext] || 0) + 1;
    }
    return JSON.stringify({
      ok: true,
      file_name: sess.data.fileName,
      file_size: sess.data.fileSize,
      entry_count: entries.length,
      top_directories: Object.entries(byTopDir).sort((a, b) => b[1] - a[1]).slice(0, 20),
      extensions: Object.entries(byExt).sort((a, b) => b[1] - a[1]).slice(0, 20),
    }, null, 2);
  }

  // ---------- v5.0 Tool Handlers ----------
  if (name === "app_list_synced_files") {
    const ws = await ensureWorkspaceRepo(env);
    let files = await listSyncedFiles(ws, env);
    if (args.filter) {
      const f = String(args.filter).toLowerCase();
      files = files.filter(x => x.path.toLowerCase().includes(f));
    }
    return JSON.stringify({ ok: true, workspace_repo: ws, count: files.length, files }, null, 2);
  }

  if (name === "app_dissect_entry") {
    let source = args.text !== undefined ? String(args.text) : null;
    let targetPath = safeEntryKey(args.path || "inline.txt");
    let srcFrom = "inline";
    if (source === null) {
      if (!args.path) throw new Error("Cần truyền 'path' hoặc 'text'.");
      const ws = await ensureWorkspaceRepo(env);
      const latest = await getLatestEntryContent(ws, args.path, env);
      if (latest.content === null) return JSON.stringify({ ok: false, path: targetPath, message: latest.deleted ? "File đã bị đánh dấu xóa trong hàng vá." : `Chưa có '${targetPath}' trong cache. Gọi app_read_entry trước.` }, null, 2);
      source = latest.content;
      srcFrom = latest.source;
    }
    return JSON.stringify({ ok: true, source: srcFrom, ...dissectCodeOrText(targetPath, source) }, null, 2);
  }

  if (name === "app_read_entry_lines") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, path: latest.path, message: latest.deleted ? "File đã bị đánh dấu xóa." : `Chưa có '${latest.path}' trong cache.` }, null, 2);
    const lines = latest.content.split(/\r?\n/);
    const start = Math.max(1, Number(args.start_line) || 1);
    const end = Math.min(lines.length, Number(args.end_line) || (start + 199));
    const slice = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join("\n");
    return JSON.stringify({ ok: true, path: latest.path, source: latest.source, total_lines: lines.length, start_line: start, end_line: end, content: slice }, null, 2);
  }

  if (name === "app_search_in_content") {
    const ws = await ensureWorkspaceRepo(env);
    const targetPaths = Array.isArray(args.paths) && args.paths.length
      ? args.paths.map(safeEntryKey)
      : (await listSyncedFiles(ws, env)).map(f => f.path).slice(0, 40);
    const flags = args.case_sensitive ? "g" : "gi";
    let re;
    try { re = new RegExp(args.is_regex ? args.pattern : escapeRegExp(args.pattern), flags); }
    catch (e) { throw new Error(`Regex lỗi: ${e.message}`); }
    const ctx = Math.max(0, Math.min(Number(args.context_lines) ?? 1, 5));
    const limit = Math.min(Number(args.limit) || 80, 250);
    const matches = [];
    for (const p of targetPaths) {
      if (matches.length >= limit) break;
      const latest = await getLatestEntryContent(ws, p, env);
      if (!latest.content) continue;
      const lines = latest.content.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < limit; i++) {
        re.lastIndex = 0;
        if (re.test(lines[i])) {
          const from = Math.max(0, i - ctx);
          const to = Math.min(lines.length - 1, i + ctx);
          matches.push({
            path: p,
            line: i + 1,
            match: lines[i].slice(0, 240),
            context: lines.slice(from, to + 1).map((l, k) => `${from + k + 1}: ${l.slice(0, 200)}`).join("\n"),
          });
        }
      }
    }
    return JSON.stringify({ ok: true, scanned_files: targetPaths.length, match_count: matches.length, matches }, null, 2);
  }

  if (name === "app_find_urls_and_secrets") {
    const ws = await ensureWorkspaceRepo(env);
    const targetPaths = Array.isArray(args.paths) && args.paths.length
      ? args.paths.map(safeEntryKey)
      : (await listSyncedFiles(ws, env)).map(f => f.path).slice(0, 40);
    const findings = [];
    for (const p of targetPaths) {
      const latest = await getLatestEntryContent(ws, p, env);
      if (!latest.content) continue;
      const s = latest.content;
      const urls = [...new Set((s.match(/https?:\/\/[^\s"'<>)\]}]+/gi) || []))].slice(0, 40);
      const ips = [...new Set((s.match(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g) || []))].slice(0, 20);
      const emails = [...new Set((s.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []))].slice(0, 20);
      const secrets = [];
      const secRe = /(?:api[_-]?key|secret|token|password|auth[_-]?key|bearer|webhook)\s*[:=]\s*["']?([A-Za-z0-9._\-/+]{8,120})/gi;
      let m;
      while ((m = secRe.exec(s)) !== null && secrets.length < 20) secrets.push(m[0].slice(0, 120));
      const debugFlags = [...new Set((s.match(/(?:debuggable|isDebug|DEBUG_MODE|usesCleartextTraffic)\s*[:=]\s*["']?(?:true|1)/gi) || []))].slice(0, 10);
      if (urls.length || ips.length || emails.length || secrets.length || debugFlags.length) {
        findings.push({ path: p, urls, ips, emails, potential_secrets: secrets, debug_flags: debugFlags });
      }
    }
    return JSON.stringify({ ok: true, scanned_files: targetPaths.length, files_with_findings: findings.length, findings }, null, 2);
  }

  if (name === "app_inspect_smali") {
    let source = args.text !== undefined ? String(args.text) : null;
    let p = safeEntryKey(args.path || "inline.smali");
    if (source === null) {
      if (!args.path) throw new Error("Cần truyền 'path' hoặc 'text'.");
      const ws = await ensureWorkspaceRepo(env);
      const latest = await getLatestEntryContent(ws, p, env);
      if (latest.content === null) return JSON.stringify({ ok: false, path: p, message: `Chưa có '${p}' trong cache.` }, null, 2);
      source = latest.content;
    }
    return JSON.stringify({ ok: true, path: p, ...dissectSmaliText(source) }, null, 2);
  }

  if (name === "app_hex_inspect") {
    let bytes;
    if (args.content !== undefined) {
      bytes = args.encoding === "base64" ? base64ToBytes(args.content) : new TextEncoder().encode(String(args.content));
    } else if (args.path) {
      const ws = await ensureWorkspaceRepo(env);
      const latest = await getLatestEntryContent(ws, args.path, env);
      if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${args.path}' trong cache.` }, null, 2);
      bytes = (args.encoding === "base64" || latest.encoding === "base64") ? base64ToBytes(latest.content) : new TextEncoder().encode(latest.content);
    } else {
      throw new Error("Cần truyền 'path' hoặc 'content'.");
    }
    return JSON.stringify({ ok: true, ...formatHexDump(bytes, args.offset, args.length) }, null, 2);
  }

  if (name === "app_write_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const p = safeEntryKey(args.path);
    const enc = args.encoding === "base64" ? "base64" : "utf8";
    let content = String(args.content ?? "");
    let fixes = [];
    if (enc === "utf8" && args.auto_fix) {
      const af = autoFixCode(p, content);
      content = af.fixed_code;
      fixes = af.changes;
    }
    const existing = await getLatestEntryContent(ws, p, env);
    const action = args.action || (existing.content !== null && !existing.deleted ? "replace" : "add");
    if (enc === "utf8" && action === "replace" && existing.content && existing.content.length > 4096 && content.length < existing.content.length * 0.75 && !args.allow_shrink) {
      throw new Error(`CHẶN AN TOÀN (ANTI-SHRINK): Nội dung mới (${content.length} bytes) nhỏ hơn >25% so với file gốc (${existing.content.length} bytes). Để tránh mất code/hỏng file lớn, hãy dùng app_queue_surgical_patch (insert_after/insert_before/replace_text/append) hoặc đặt allow_shrink=true.`);
    }
    const validation = enc === "utf8" ? validateCode(p, content) : { ok: true, skipped: "binary/base64" };
    if (enc === "utf8" && !validation.ok && !args.allow_syntax_errors) {
      throw new Error(`CHẶN LỖI CÚ PHÁP trong '${p}': ${validation.issues.join(" | ")}. Hãy sửa lỗi trước khi ghi hoặc đặt allow_syntax_errors=true.`);
    }
    const q = await appendPatches(env, [{ path: p, action, encoding: enc, content, allow_shrink: args.allow_shrink }], args.summary || `${action} ${p}`);
    return JSON.stringify({ ok: true, path: p, action, encoding: enc, bytes: content.length, auto_fixes: fixes, validation, queued_total: q.total }, null, 2);
  }

  if (name === "app_edit_entry_lines") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, path: latest.path, message: `Chưa có '${latest.path}' trong cache.` }, null, 2);
    const lines = latest.content.split(/\r?\n/);
    const start = Math.max(1, Math.min(Number(args.start_line) || 1, lines.length + 1));
    const end = Math.max(start, Math.min(Number(args.end_line) || start, lines.length));
    const newLines = args.content !== undefined ? String(args.content).split(/\r?\n/) : [];
    const before = lines.length;
    if (args.mode === "replace_lines") lines.splice(start - 1, end - start + 1, ...newLines);
    else if (args.mode === "delete_lines") lines.splice(start - 1, end - start + 1);
    else if (args.mode === "insert_before") lines.splice(start - 1, 0, ...newLines);
    else if (args.mode === "insert_after") lines.splice(Math.min(start, lines.length), 0, ...newLines);
    else throw new Error(`mode không hợp lệ: ${args.mode}`);
    const updated = lines.join("\n");
    const validation = validateCode(latest.path, updated);
    const q = await appendPatches(env, [{ path: latest.path, action: "replace", encoding: "utf8", content: updated }], args.summary || `${args.mode} L${start}-${end} in ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, mode: args.mode, lines_before: before, lines_after: lines.length, validation, queued_total: q.total }, null, 2);
  }

  if (name === "app_regex_replace") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, path: latest.path, message: `Chưa có '${latest.path}' trong cache.` }, null, 2);
    const flags = args.flags || "g";
    let re;
    try { re = new RegExp(args.pattern, flags); } catch (e) { throw new Error(`Regex lỗi: ${e.message}`); }
    const count = (latest.content.match(re.global ? re : new RegExp(re.source, re.flags + "g")) || []).length;
    if (count === 0) return JSON.stringify({ ok: false, path: latest.path, matches: 0, message: "Không khớp pattern nào." }, null, 2);
    const updated = latest.content.replace(re, args.replace ?? "");
    const diff = buildLineDiff(latest.content, updated, 80);
    if (args.dry_run) return JSON.stringify({ ok: true, dry_run: true, path: latest.path, matches: count, diff }, null, 2);
    const validation = validateCode(latest.path, updated);
    const q = await appendPatches(env, [{ path: latest.path, action: "replace", encoding: "utf8", content: updated }], args.summary || `Regex replace (${count}) in ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, matches: count, validation, diff_preview: diff.slice(0, 40), queued_total: q.total }, null, 2);
  }

  if (name === "app_delete_entries") {
    const ws = await ensureWorkspaceRepo(env);
    const toDelete = new Set((args.paths || []).map(safeEntryKey).filter(Boolean));
    if (args.pattern) {
      const sess = await ghGetJsonFile(ws, "session.json", env);
      const entries = Array.isArray(sess?.data?.entries) ? sess.data.entries : [];
      let re;
      try { re = new RegExp(args.pattern, "i"); } catch (_) { re = new RegExp(escapeRegExp(args.pattern), "i"); }
      for (const e of entries) if (re.test(String(e))) toDelete.add(safeEntryKey(e));
    }
    const list = [...toDelete];
    if (!list.length) return JSON.stringify({ ok: false, message: "Không tìm thấy entry nào để xóa." }, null, 2);
    if (args.dry_run) return JSON.stringify({ ok: true, dry_run: true, count: list.length, will_delete: list.slice(0, 300) }, null, 2);
    const patches = list.slice(0, 300).map(p => ({ path: p, action: "delete", encoding: "utf8", content: "" }));
    const q = await appendPatches(env, patches, args.summary || `Delete ${patches.length} entry(ies)`);
    return JSON.stringify({ ok: true, deleted_count: patches.length, deleted: list.slice(0, 100), queued_total: q.total }, null, 2);
  }

  if (name === "app_rename_move_entry") {
    const moves = (args.moves || []).filter(m => m.from && m.to).map(m => ({
      path: safeEntryKey(m.from),
      new_path: safeEntryKey(m.to),
      action: "rename",
      encoding: "utf8",
      content: "",
    }));
    if (!moves.length) throw new Error("Cần ít nhất 1 cặp { from, to }.");
    const q = await appendPatches(env, moves, args.summary || `Rename/move ${moves.length} entry(ies)`);
    return JSON.stringify({ ok: true, renamed_count: moves.length, moves: moves.map(m => ({ from: m.path, to: m.new_path })), queued_total: q.total }, null, 2);
  }

  if (name === "app_copy_duplicate_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.from, env);
    if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${args.from}' trong cache.` }, null, 2);
    let content = latest.content;
    if (args.find !== undefined) content = content.split(args.find).join(args.replace ?? "");
    const to = safeEntryKey(args.to);
    const q = await appendPatches(env, [{ path: to, action: "add", encoding: latest.encoding || "utf8", content }], args.summary || `Copy ${latest.path} -> ${to}`);
    return JSON.stringify({ ok: true, from: latest.path, to, bytes: content.length, queued_total: q.total }, null, 2);
  }

  if (name === "app_transform_json") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${latest.path}' trong cache.` }, null, 2);
    let obj;
    try { obj = JSON.parse(latest.content); } catch (e) { return JSON.stringify({ ok: false, error: `JSON gốc không hợp lệ: ${e.message}` }, null, 2); }
    let parsedVal = args.value_json;
    if (args.value_json !== undefined) {
      try { parsedVal = JSON.parse(args.value_json); } catch (_) { parsedVal = args.value_json; }
    }
    if (args.op === "get") {
      const val = args.json_path ? jsonGetPath(obj, args.json_path) : obj;
      return JSON.stringify({ ok: true, path: latest.path, json_path: args.json_path || "(root)", value: val }, null, 2);
    }
    if (args.op === "set") {
      if (!args.json_path) throw new Error("Cần 'json_path' cho op=set.");
      jsonSetPath(obj, args.json_path, parsedVal);
    } else if (args.op === "delete") {
      if (!args.json_path) throw new Error("Cần 'json_path' cho op=delete.");
      jsonDeletePath(obj, args.json_path);
    } else if (args.op === "merge") {
      if (args.json_path) {
        const cur = jsonGetPath(obj, args.json_path);
        jsonSetPath(obj, args.json_path, deepMergeObjects(cur, parsedVal));
      } else {
        obj = deepMergeObjects(obj, parsedVal);
      }
    } else if (args.op === "push_array") {
      if (!args.json_path) throw new Error("Cần 'json_path' cho op=push_array.");
      let arr = jsonGetPath(obj, args.json_path);
      if (!Array.isArray(arr)) arr = [];
      arr.push(parsedVal);
      jsonSetPath(obj, args.json_path, arr);
    }
    const updated = JSON.stringify(obj, null, 2) + "\n";
    const q = await appendPatches(env, [{ path: latest.path, action: "replace", encoding: "utf8", content: updated }], args.summary || `JSON ${args.op} ${args.json_path || ""} in ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, op: args.op, json_path: args.json_path || "(root)", queued_total: q.total }, null, 2);
  }

  if (name === "app_transform_xml") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${latest.path}' trong cache.` }, null, 2);
    if (latest.content.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML")) {
      return JSON.stringify({ ok: false, mode: "binary_axml", message: "File XML gốc là binary AXML nên không sửa text thô. Dùng app_write_entry lưu patch riêng hoặc decompile bằng apktool trước." }, null, 2);
    }
    let xml = latest.content;
    if (args.op === "add_node") {
      const parent = args.parent_tag || "manifest";
      const closeRe = new RegExp(`(</${escapeRegExp(parent)}\\s*>)`, "i");
      if (!closeRe.test(xml)) throw new Error(`Không tìm thấy thẻ đóng </${parent}>.`);
      xml = xml.replace(closeRe, `    ${args.node_xml || ""}\n$1`);
    } else if (args.op === "remove_node") {
      if (!args.tag) throw new Error("Cần 'tag' cho remove_node.");
      const t = escapeRegExp(args.tag);
      const filter = args.match_attr ? escapeRegExp(args.match_attr) : "";
      const selfClose = new RegExp(`^.*<${t}[^>]*${filter}[^>]*/>\\s*\\r?\\n?`, "gm");
      const paired = new RegExp(`^.*<${t}[^>]*${filter}[^>]*>[\\s\\S]*?</${t}>\\s*\\r?\\n?`, "gm");
      xml = xml.replace(selfClose, "").replace(paired, "");
    } else if (args.op === "replace_tag_attr") {
      if (!args.tag || !args.attr_name) throw new Error("Cần 'tag' và 'attr_name'.");
      const t = escapeRegExp(args.tag);
      const filter = args.match_attr ? escapeRegExp(args.match_attr) : "";
      const re = new RegExp(`<${t}(?=[^>]*${filter})[^>]*>`, "i");
      if (!re.test(xml)) throw new Error(`Không tìm thấy thẻ <${args.tag}> khớp điều kiện.`);
      xml = xml.replace(re, m => setXmlAttr(m, args.attr_name, args.attr_value ?? ""));
    } else if (args.op === "set_element_text") {
      if (!args.tag) throw new Error("Cần 'tag'.");
      const t = escapeRegExp(args.tag);
      const filter = args.match_attr ? escapeRegExp(args.match_attr) : "";
      const re = new RegExp(`(<${t}[^>]*${filter}[^>]*>)([\\s\\S]*?)(</${t}>)`, "i");
      if (!re.test(xml)) throw new Error(`Không tìm thấy phần tử <${args.tag}>.`);
      xml = xml.replace(re, `$1${String(args.text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}$3`);
    }
    const validation = validateCode(latest.path, xml);
    const q = await appendPatches(env, [{ path: latest.path, action: "replace", encoding: "utf8", content: xml }], args.summary || `XML ${args.op} in ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, op: args.op, validation, queued_total: q.total }, null, 2);
  }

  if (name === "app_transform_properties") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    let lines = latest.content !== null ? latest.content.split(/\r?\n/) : [];
    const delSet = new Set(args.delete_keys || []);
    const setObj = args.set && typeof args.set === "object" ? args.set : {};
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      const m = line.match(/^\s*([^#;=\s]+)\s*=/);
      if (m) {
        const k = m[1];
        if (delSet.has(k)) continue;
        if (Object.prototype.hasOwnProperty.call(setObj, k)) {
          out.push(`${k}=${setObj[k]}`);
          seen.add(k);
          continue;
        }
      }
      out.push(line);
    }
    for (const [k, v] of Object.entries(setObj)) {
      if (!seen.has(k)) out.push(`${k}=${v}`);
    }
    const updated = out.join("\n") + "\n";
    const action = latest.content !== null ? "replace" : "add";
    const q = await appendPatches(env, [{ path: latest.path, action, encoding: "utf8", content: updated }], args.summary || `Update properties ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, action, set_keys: Object.keys(setObj), deleted_keys: [...delSet], queued_total: q.total }, null, 2);
  }

  if (name === "app_patch_smali_method") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${latest.path}' trong cache.` }, null, 2);
    const patched = patchSmaliMethod(latest.content, args.method_selector, args.mode, args.code);
    const q = await appendPatches(env, [{ path: latest.path, action: "replace", encoding: "utf8", content: patched.updated }], args.summary || `Smali ${args.mode} on ${args.method_selector}`);
    return JSON.stringify({ ok: true, path: latest.path, signature: patched.signature, start_line: patched.start_line, end_line: patched.end_line, mode: args.mode, queued_total: q.total }, null, 2);
  }

  if (name === "app_hex_patch") {
    const ws = await ensureWorkspaceRepo(env);
    let bytes;
    const p = safeEntryKey(args.path);
    if (args.base64_input) {
      bytes = base64ToBytes(args.base64_input);
    } else {
      const latest = await getLatestEntryContent(ws, p, env);
      if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${p}' trong cache. Truyền base64_input hoặc sync file trước.` }, null, 2);
      bytes = latest.encoding === "base64" ? base64ToBytes(latest.content) : new TextEncoder().encode(latest.content);
    }
    const out = new Uint8Array(bytes);
    let replacements = 0;
    if (args.offset !== undefined && args.write_hex) {
      const off = Number(args.offset);
      const wb = parseHexBytes(args.write_hex);
      if (off < 0 || off + wb.length > out.length) throw new Error(`Offset vượt kích thước file (${out.length} bytes).`);
      out.set(wb, off);
      replacements = 1;
    } else if (args.find_hex && args.replace_hex) {
      const findB = parseHexBytes(args.find_hex);
      const repB = parseHexBytes(args.replace_hex);
      if (findB.length !== repB.length) throw new Error("find_hex và replace_hex phải cùng độ dài byte để không làm lệch offset binary.");
      let idx = 0;
      while ((idx = findBytePattern(out, findB, idx)) >= 0) {
        out.set(repB, idx);
        replacements++;
        idx += findB.length;
        if (!args.replace_all) break;
      }
      if (!replacements) return JSON.stringify({ ok: false, path: p, replacements: 0, message: "Không tìm thấy chuỗi byte find_hex." }, null, 2);
    } else {
      throw new Error("Cần (offset + write_hex) hoặc (find_hex + replace_hex).");
    }
    const b64 = bytesToBase64(out);
    const q = await appendPatches(env, [{ path: p, action: "replace", encoding: "base64", content: b64 }], args.summary || `Hex patch (${replacements}) ${p}`);
    return JSON.stringify({ ok: true, path: p, bytes: out.length, replacements, queued_total: q.total }, null, 2);
  }

  if (name === "app_remake_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const latest = await getLatestEntryContent(ws, args.path, env);
    let next = String(args.new_content ?? "");
    let fixes = [];
    if (args.auto_fix !== false) {
      const af = autoFixCode(latest.path, next);
      next = af.fixed_code;
      fixes = af.changes;
    }
    const patches = [];
    if (latest.content !== null && args.backup_original !== false) {
      patches.push({ path: `nexus_backups/${latest.path}.bak`, action: "add", encoding: "utf8", content: latest.content });
    }
    patches.push({ path: latest.path, action: latest.content !== null ? "replace" : "add", encoding: "utf8", content: next });
    const diff = latest.content !== null ? buildLineDiff(latest.content, next, 60) : [];
    if (latest.content && latest.content.length > 4096 && next.length < latest.content.length * 0.75 && !args.allow_shrink) {
      throw new Error(`CHẶN AN TOÀN (ANTI-SHRINK): Bản remake (${next.length} bytes) nhỏ hơn >25% so với file gốc (${latest.content.length} bytes). Dùng app_queue_surgical_patch nếu chỉ cần thêm menu/chức năng, hoặc truyền allow_shrink=true.`);
    }
    const validation = validateCode(latest.path, next);
    if (!validation.ok && !args.allow_syntax_errors) {
      throw new Error(`CHẶN LỖI CÚ PHÁP trong '${latest.path}': ${validation.issues.join(" | ")}.`);
    }
    const q = await appendPatches(env, patches, args.summary || `Remake ${latest.path}`);
    return JSON.stringify({ ok: true, path: latest.path, backed_up: patches.length === 2, auto_fixes: fixes, validation, diff_preview: diff.slice(0, 40), queued_total: q.total }, null, 2);
  }

  if (name === "app_repackage_rename_id") {
    const ws = await ensureWorkspaceRepo(env);
    const oldId = String(args.old_id || "").trim();
    const newId = String(args.new_id || "").trim();
    if (!oldId || !newId) throw new Error("Cần old_id và new_id.");
    const oldSlash = oldId.replace(/\./g, "/");
    const newSlash = newId.replace(/\./g, "/");
    const targetPaths = Array.isArray(args.paths) && args.paths.length
      ? args.paths.map(safeEntryKey)
      : (await listSyncedFiles(ws, env)).map(f => f.path).slice(0, 50);
    const patches = [];
    const preview = [];
    for (const p of targetPaths) {
      const latest = await getLatestEntryContent(ws, p, env);
      if (!latest.content || latest.content.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML")) continue;
      let updated = latest.content.split(oldId).join(newId);
      if (oldSlash !== oldId) updated = updated.split(oldSlash).join(newSlash);
      if (updated !== latest.content) {
        preview.push({ path: p, old_bytes: latest.content.length, new_bytes: updated.length });
        patches.push({ path: p, action: "replace", encoding: "utf8", content: updated });
      }
    }
    if (args.dry_run) return JSON.stringify({ ok: true, dry_run: true, old_id: oldId, new_id: newId, will_modify: preview }, null, 2);
    let q = null;
    if (patches.length) q = await appendPatches(env, patches, args.summary || `Repackage ${oldId} -> ${newId}`);
    return JSON.stringify({ ok: true, old_id: oldId, new_id: newId, modified_files: preview, queued_total: q?.total || 0 }, null, 2);
  }

  if (name === "app_manage_manifest_components") {
    const ws = await ensureWorkspaceRepo(env);
    const p = safeEntryKey(args.path || "AndroidManifest.xml");
    const latest = await getLatestEntryContent(ws, p, env);
    if (latest.content === null) return JSON.stringify({ ok: false, message: `Chưa có '${p}' trong cache.` }, null, 2);
    if (latest.content.includes("ĐÃ GIẢI MÃ TỪ ANDROID BINARY XML")) {
      return JSON.stringify({ ok: false, mode: "binary_axml", message: "Manifest gốc là binary AXML — không ghi đè text thô. Dùng app_add_permission để ghi chú manifest patch cho bước rebuild apktool/Gradle." }, null, 2);
    }
    let xml = latest.content;
    const changes = [];
    if (args.package_name) { xml = xml.replace(/<manifest[^>]*>/i, m => setXmlAttr(m, "package", args.package_name)); changes.push(`package=${args.package_name}`); }
    if (args.version_code) { xml = xml.replace(/<manifest[^>]*>/i, m => setXmlAttr(m, "android:versionCode", args.version_code)); changes.push(`versionCode=${args.version_code}`); }
    if (args.version_name) { xml = xml.replace(/<manifest[^>]*>/i, m => setXmlAttr(m, "android:versionName", args.version_name)); changes.push(`versionName=${args.version_name}`); }
    if (args.app_label) { xml = xml.replace(/<application[^>]*>/i, m => setXmlAttr(m, "android:label", args.app_label)); changes.push(`label=${args.app_label}`); }
    if (args.debuggable !== undefined) { xml = xml.replace(/<application[^>]*>/i, m => setXmlAttr(m, "android:debuggable", String(Boolean(args.debuggable)))); changes.push(`debuggable=${args.debuggable}`); }
    if (args.uses_cleartext_traffic !== undefined) { xml = xml.replace(/<application[^>]*>/i, m => setXmlAttr(m, "android:usesCleartextTraffic", String(Boolean(args.uses_cleartext_traffic)))); changes.push(`usesCleartextTraffic=${args.uses_cleartext_traffic}`); }
    for (const rawPerm of (args.add_permissions || [])) {
      const perm = rawPerm.startsWith("android.permission.") ? rawPerm : `android.permission.${rawPerm}`;
      if (!xml.includes(perm)) {
        xml = xml.replace(/(<manifest[^>]*>)/i, `$1\n    <uses-permission android:name="${perm}" />`);
        changes.push(`+perm:${perm}`);
      }
    }
    for (const rawPerm of (args.remove_permissions || [])) {
      const perm = rawPerm.startsWith("android.permission.") ? rawPerm : `android.permission.${rawPerm}`;
      const re = new RegExp(`^.*<uses-permission[^>]*android:name="${escapeRegExp(perm)}"[^>]*/>\\s*\\r?\\n?`, "gm");
      if (re.test(xml)) { xml = xml.replace(re, ""); changes.push(`-perm:${perm}`); }
    }
    for (const md of (args.add_meta_data || [])) {
      xml = xml.replace(/(<\/application\s*>)/i, `    <meta-data android:name="${md.name}" android:value="${md.value}" />\n$1`);
      changes.push(`+meta:${md.name}`);
    }
    const validation = validateCode(p, xml);
    const q = await appendPatches(env, [{ path: p, action: "replace", encoding: "utf8", content: xml }], args.summary || `Manifest update: ${changes.join(", ")}`);
    return JSON.stringify({ ok: true, path: p, changes, validation, queued_total: q.total }, null, 2);
  }

  if (name === "app_strip_signatures") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) return JSON.stringify({ ok: false, message: "Chưa có session từ app." }, null, 2);
    const entries = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    const sigFiles = entries.map(String).filter(e => /^META-INF\/(?:MANIFEST\.MF|[^/]+\.(?:RSA|DSA|EC|SF))$/i.test(e));
    if (!sigFiles.length) return JSON.stringify({ ok: true, found: 0, message: "Không tìm thấy file chữ ký META-INF." }, null, 2);
    if (args.dry_run) return JSON.stringify({ ok: true, dry_run: true, found: sigFiles.length, files: sigFiles }, null, 2);
    const q = await appendPatches(env, sigFiles.map(p => ({ path: p, action: "delete", encoding: "utf8", content: "" })), `Strip ${sigFiles.length} signature file(s)`);
    return JSON.stringify({ ok: true, stripped_count: sigFiles.length, files: sigFiles, queued_total: q.total }, null, 2);
  }

  if (name === "app_manage_patches") {
    const ws = await ensureWorkspaceRepo(env);
    const doc = await ghGetJsonFile(ws, "patches.json", env);
    let list = Array.isArray(doc?.data?.patches) ? doc.data.patches : [];
    if (args.action === "list") {
      return JSON.stringify({
        ok: true,
        total: list.length,
        patches: list.map(p => ({ id: p.id, path: p.path, action: p.action, new_path: p.new_path, encoding: p.encoding, bytes: String(p.content || "").length, summary: p.summary, createdAt: p.createdAt })),
      }, null, 2);
    }
    const before = list.length;
    if (args.action === "remove_by_id") {
      list = list.filter(p => p.id !== args.id);
    } else if (args.action === "remove_by_path") {
      const target = safeEntryKey(args.path);
      list = list.filter(p => safeEntryKey(p.path) !== target);
    } else if (args.action === "compact") {
      list = compactPatchList(list);
    }
    await ghPutFilesAtomic(ws, [{ path: "patches.json", content: JSON.stringify({ patches: list, updatedAt: new Date().toISOString() }, null, 2) }], `Manage patches: ${args.action}`, env);
    return JSON.stringify({ ok: true, action: args.action, before, after: list.length, removed: before - list.length }, null, 2);
  }

  if (name === "app_batch_queue_ops") {
    const ws = await ensureWorkspaceRepo(env);
    const patches = [];
    const results = [];
    for (const item of (args.ops || [])) {
      const p = safeEntryKey(item.path);
      if (item.op === "add" || item.op === "replace") {
        patches.push({ path: p, action: item.op, encoding: item.encoding || "utf8", content: item.content ?? "" });
        results.push({ op: item.op, path: p, ok: true });
      } else if (item.op === "delete") {
        patches.push({ path: p, action: "delete", encoding: "utf8", content: "" });
        results.push({ op: "delete", path: p, ok: true });
      } else if (item.op === "rename") {
        patches.push({ path: p, action: "rename", new_path: safeEntryKey(item.new_path), encoding: "utf8", content: "" });
        results.push({ op: "rename", from: p, to: safeEntryKey(item.new_path), ok: true });
      } else if (item.op === "copy") {
        const latest = await getLatestEntryContent(ws, p, env);
        if (latest.content === null) { results.push({ op: "copy", path: p, ok: false, error: "not_cached" }); continue; }
        let c = latest.content;
        if (item.find !== undefined) c = c.split(item.find).join(item.replace ?? "");
        patches.push({ path: safeEntryKey(item.new_path), action: "add", encoding: latest.encoding || "utf8", content: c });
        results.push({ op: "copy", from: p, to: safeEntryKey(item.new_path), ok: true });
      } else if (item.op === "edit_text" || item.op === "regex_replace") {
        const latest = await getLatestEntryContent(ws, p, env);
        if (latest.content === null) { results.push({ op: item.op, path: p, ok: false, error: "not_cached" }); continue; }
        let next = latest.content;
        if (item.op === "regex_replace") next = next.replace(new RegExp(item.find, item.flags || "g"), item.replace ?? "");
        else next = item.replace_all ? next.split(item.find).join(item.replace ?? "") : next.replace(item.find, item.replace ?? "");
        if (next !== latest.content) {
          patches.push({ path: p, action: "replace", encoding: "utf8", content: next });
          results.push({ op: item.op, path: p, ok: true, changed: true });
        } else {
          results.push({ op: item.op, path: p, ok: true, changed: false });
        }
      }
    }
    let q = null;
    if (patches.length) q = await appendPatches(env, patches, args.summary || `Batch ${patches.length} op(s)`);
    return JSON.stringify({ ok: true, queued_count: patches.length, results, queued_total: q?.total || 0 }, null, 2);
  }

  if (name === "github_edit_file") {
    if (isProtectedStudioRepo(args.repo, env)) throw new Error("BỊ CHẶN AN TOÀN: Không sửa trực tiếp repo Nexus AI Studio.");
    const branch = args.branch || "main";
    const orig = await ghGetTextFile(args.repo, args.path, env, branch, args.token);
    if (orig === null && args.new_content === undefined) throw new Error(`Không tìm thấy ${args.path} trên ${args.repo}@${branch}`);
    let updated = args.new_content !== undefined ? String(args.new_content) : orig;
    if (args.new_content === undefined) {
      if (args.find !== undefined) {
        if (args.is_regex) updated = updated.replace(new RegExp(args.find, args.flags || "g"), args.replace ?? "");
        else updated = args.replace_all ? updated.split(args.find).join(args.replace ?? "") : updated.replace(args.find, args.replace ?? "");
      }
      if (args.prepend) updated = args.prepend + updated;
      if (args.append) updated = updated + args.append;
      if (updated === orig) return JSON.stringify({ ok: false, message: "Nội dung không thay đổi." }, null, 2);
    }
    const validation = validateCode(args.path, updated);
    const pushed = await ghPutFilesAtomic(args.repo, [{ path: args.path, content: updated }], args.message || `Edit ${args.path} via Nexus MCP v5`, env, branch, args.token);
    return JSON.stringify({ ok: true, repo: args.repo, path: args.path, branch, validation, diff_preview: orig !== null ? buildLineDiff(orig, updated, 40) : [], pushed }, null, 2);
  }

  if (name === "github_get_build_logs") {
    const h = ghHeaders(env, args.token);
    let runId = args.run_id;
    let jobId = args.job_id;
    if (!runId && !jobId) {
      const rr = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs?per_page=10`, { headers: h });
      if (!rr.ok) throw new Error(`Runs HTTP ${rr.status}`);
      const runs = (await rr.json()).workflow_runs || [];
      const failed = runs.find(r => r.conclusion === "failure") || runs[0];
      if (!failed) return JSON.stringify({ ok: false, message: "Không có workflow run nào." }, null, 2);
      runId = failed.id;
    }
    let jobs = [];
    if (runId) {
      const jr = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${runId}/jobs`, { headers: h });
      if (jr.ok) jobs = (await jr.json()).jobs || [];
      if (!jobId) {
        const failedJob = jobs.find(j => j.conclusion === "failure") || jobs[0];
        if (failedJob) jobId = failedJob.id;
      }
    }
    let logTail = null;
    if (jobId) {
      const lr = await fetch(`https://api.github.com/repos/${args.repo}/actions/jobs/${jobId}/logs`, { headers: h, redirect: "follow" });
      if (lr.ok) {
        const txt = await lr.text();
        const max = Math.max(1000, Math.min(Number(args.tail_chars) || 10000, 30000));
        logTail = txt.length > max ? txt.slice(-max) : txt;
      } else {
        logTail = `Cannot fetch log HTTP ${lr.status}`;
      }
    }
    return JSON.stringify({
      ok: true,
      repo: args.repo,
      run_id: runId,
      job_id: jobId,
      jobs: jobs.map(j => ({
        id: j.id,
        name: j.name,
        status: j.status,
        conclusion: j.conclusion,
        failed_steps: (j.steps || []).filter(s => s.conclusion === "failure").map(s => s.name),
      })),
      log_tail: logTail,
    }, null, 2);
  }

  // ---------- v5.1 Offset Finder & Binary Inspector Handlers ----------
  if (name === "app_find_hex_offset") {
    const bytes = await resolveBinaryBytes(args, env);
    const tokens = parseAobPattern(args.pattern);
    const start = args.start_offset !== undefined ? parseOffsetNumber(args.start_offset) : 0;
    const limit = Math.min(Number(args.limit) || 100, 500);
    const matches = findAobMatches(bytes, tokens, start, limit);
    return JSON.stringify({ ok: true, buffer_bytes: bytes.length, pattern_length: tokens.length, match_count: matches.length, matches }, null, 2);
  }

  if (name === "app_find_string_offset") {
    const bytes = await resolveBinaryBytes(args, env);
    const strEnc = args.string_encoding || "utf8";
    const limit = Math.min(Number(args.limit) || 100, 500);
    const queryStr = String(args.query ?? "");
    if (!queryStr) throw new Error("Thiếu 'query'.");
    const hits = [];
    if (args.case_sensitive === false && (strEnc === "utf8" || strEnc === "ascii")) {
      const needle = encodeStringForSearch(queryStr.toLowerCase(), strEnc);
      const lowerBytes = new Uint8Array(bytes.length);
      for (let i = 0; i < bytes.length; i++) lowerBytes[i] = (bytes[i] >= 65 && bytes[i] <= 90) ? bytes[i] + 32 : bytes[i];
      let idx = 0;
      while ((idx = findBytePattern(lowerBytes, needle, idx)) >= 0 && hits.length < limit) {
        hits.push({ offset: idx, hex: toHexAddr(idx), byte_length: needle.length, encoding: strEnc });
        idx += 1;
      }
    } else {
      const needle = encodeStringForSearch(queryStr, strEnc);
      let idx = 0;
      while ((idx = findBytePattern(bytes, needle, idx)) >= 0 && hits.length < limit) {
        hits.push({ offset: idx, hex: toHexAddr(idx), byte_length: needle.length, encoding: strEnc });
        idx += 1;
      }
    }
    return JSON.stringify({ ok: true, query: queryStr, string_encoding: strEnc, buffer_bytes: bytes.length, match_count: hits.length, matches: hits }, null, 2);
  }

  if (name === "app_find_value_offset") {
    const bytes = await resolveBinaryBytes(args, env);
    const endian = args.endian || "le";
    const needle = encodeNumericValue(args.value, args.data_type, endian);
    const limit = Math.min(Number(args.limit) || 100, 500);
    const hits = [];
    let idx = 0;
    while ((idx = findBytePattern(bytes, needle, idx)) >= 0 && hits.length < limit) {
      hits.push({
        offset: idx,
        hex: toHexAddr(idx),
        bytes_hex: [...needle].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" "),
      });
      idx += 1;
    }
    return JSON.stringify({ ok: true, value: args.value, data_type: args.data_type, endian, buffer_bytes: bytes.length, match_count: hits.length, matches: hits }, null, 2);
  }

  if (name === "app_read_at_offset") {
    const bytes = await resolveBinaryBytes(args, env);
    const off = parseOffsetNumber(args.offset);
    return JSON.stringify({ ok: true, ...inspectValuesAtOffset(bytes, off) }, null, 2);
  }

  if (name === "app_convert_offset") {
    const off = parseOffsetNumber(args.offset);
    const align = Math.max(1, Number(args.alignment) || 16);
    const out = {
      ok: true,
      decimal: off,
      hex: toHexAddr(off),
      hex_short: "0x" + off.toString(16).toUpperCase(),
      aligned_down: { decimal: Math.floor(off / align) * align, hex: toHexAddr(Math.floor(off / align) * align), alignment: align },
      aligned_up: { decimal: Math.ceil(off / align) * align, hex: toHexAddr(Math.ceil(off / align) * align), alignment: align },
    };
    if (args.base !== undefined) {
      const base = parseOffsetNumber(args.base);
      out.relative_to_base = { base: toHexAddr(base), delta_dec: off - base, delta_hex: (off - base >= 0 ? "+" : "-") + "0x" + Math.abs(off - base).toString(16).toUpperCase() };
    }
    if (args.other_offset !== undefined) {
      const other = parseOffsetNumber(args.other_offset);
      out.distance = { other: toHexAddr(other), delta_dec: other - off, delta_hex: (other - off >= 0 ? "+" : "-") + "0x" + Math.abs(other - off).toString(16).toUpperCase(), abs_bytes: Math.abs(other - off) };
    }
    return JSON.stringify(out, null, 2);
  }

  if (name === "app_diff_binary_offsets") {
    const enc = args.encoding || "base64";
    const a = enc === "base64" ? base64ToBytes(args.original_content) : new TextEncoder().encode(String(args.original_content));
    const b = enc === "base64" ? base64ToBytes(args.modified_content) : new TextEncoder().encode(String(args.modified_content));
    const maxLen = Math.max(a.length, b.length);
    const maxRanges = Math.min(Number(args.max_ranges) || 100, 500);
    const ranges = [];
    let i = 0;
    while (i < maxLen && ranges.length < maxRanges) {
      if (a[i] !== b[i]) {
        const start = i;
        while (i < maxLen && a[i] !== b[i]) i++;
        const end = i - 1;
        const cap = Math.min(i, start + 32);
        ranges.push({
          start_offset: start,
          start_hex: toHexAddr(start),
          end_offset: end,
          end_hex: toHexAddr(end),
          length: i - start,
          old_hex: [...a.subarray(start, cap)].map(x => x.toString(16).toUpperCase().padStart(2, "0")).join(" "),
          new_hex: [...b.subarray(start, cap)].map(x => x.toString(16).toUpperCase().padStart(2, "0")).join(" "),
        });
      } else {
        i++;
      }
    }
    return JSON.stringify({ ok: true, original_bytes: a.length, modified_bytes: b.length, changed_ranges_count: ranges.length, ranges }, null, 2);
  }

  if (name === "app_parse_file_headers") {
    const bytes = await resolveBinaryBytes(args, env);
    return JSON.stringify({ ok: true, ...parseBinaryHeaders(bytes) }, null, 2);
  }

  if (name === "app_find_pointer_refs") {
    const bytes = await resolveBinaryBytes(args, env);
    const target = parseOffsetNumber(args.target_offset) + (args.base_address !== undefined ? parseOffsetNumber(args.base_address) : 0);
    const width = Number(args.width) === 64 ? 64 : 32;
    const le = String(args.endian || "le").toLowerCase() !== "be";
    const limit = Math.min(Number(args.limit) || 100, 500);
    const buf = new ArrayBuffer(width === 64 ? 8 : 4);
    const dv = new DataView(buf);
    if (width === 64) dv.setBigUint64(0, BigInt(target), le);
    else dv.setUint32(0, target >>> 0, le);
    const needle = new Uint8Array(buf);
    const hits = [];
    let idx = 0;
    while ((idx = findBytePattern(bytes, needle, idx)) >= 0 && hits.length < limit) {
      hits.push({ offset: idx, hex: toHexAddr(idx), target_hex: toHexAddr(target) });
      idx += 1;
    }
    return JSON.stringify({ ok: true, target_value: toHexAddr(target), width, endian: le ? "le" : "be", match_count: hits.length, matches: hits }, null, 2);
  }

  if (name === "app_generate_aob_signature") {
    const bytes = await resolveBinaryBytes(args, env);
    const off = parseOffsetNumber(args.offset);
    const len = Math.max(4, Math.min(Number(args.length) || 16, 64));
    if (off < 0 || off + len > bytes.length) throw new Error(`Khoảng [${off}, ${off + len}) vượt kích thước file (${bytes.length} bytes).`);
    const slice = bytes.subarray(off, off + len);
    const sig = [...slice].map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
    const matches = findAobMatches(bytes, [...slice], 0, 20);
    return JSON.stringify({
      ok: true,
      offset: off,
      hex: toHexAddr(off),
      length: len,
      signature: sig,
      unique_in_file: matches.length === 1,
      match_count_checked: matches.length,
    }, null, 2);
  }

  // ---------- v5.2 Android NDK / .so & ABI Manager Handlers ----------
  if (name === "app_inspect_native_libs") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) return JSON.stringify({ ok: false, message: "Chưa có session từ app." }, null, 2);
    const entries = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    const byAbi = {};
    const allLibNames = new Set();
    for (const e of entries) {
      const m = String(e).match(/^lib\/([^/]+)\/([^/]+\.so)$/i);
      if (!m) continue;
      const [, abi, file] = m;
      if (args.abi_filter && abi.toLowerCase() !== String(args.abi_filter).toLowerCase()) continue;
      if (!byAbi[abi]) byAbi[abi] = [];
      byAbi[abi].push(file);
      allLibNames.add(file);
    }
    const abis = Object.keys(byAbi).sort();
    const missingByAbi = {};
    for (const abi of abis) {
      const present = new Set(byAbi[abi]);
      const miss = [...allLibNames].filter(f => !present.has(f));
      if (miss.length) missingByAbi[abi] = miss;
    }
    return JSON.stringify({
      ok: true,
      file_name: sess.data.fileName,
      total_so_files: abis.reduce((acc, k) => acc + byAbi[k].length, 0),
      abis,
      unique_lib_names: [...allLibNames].sort(),
      by_abi: byAbi,
      missing_by_abi: missingByAbi,
    }, null, 2);
  }

  if (name === "app_manage_native_libs") {
    const ws = await ensureWorkspaceRepo(env);
    const action = args.action;
    if (action === "list") {
      return await runTool("app_inspect_native_libs", { abi_filter: args.abi }, env);
    }
    if (action === "add_so" || action === "replace_so") {
      if (!args.abi || !args.lib_name || !args.content_base64) {
        throw new Error("Cần 'abi', 'lib_name' và 'content_base64'.");
      }
      const cleanAbi = String(args.abi).trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const rawName = String(args.lib_name).trim().split("/").pop();
      const fileName = rawName.endsWith(".so") ? (rawName.startsWith("lib") ? rawName : `lib${rawName}`) : `lib${sanitizeLibName(rawName)}.so`;
      const targetPath = `lib/${cleanAbi}/${fileName}`;
      const cleanB64 = String(args.content_base64).replace(/\s+/g, "");
      const bytes = base64ToBytes(cleanB64);
      const hdr = parseBinaryHeaders(bytes);
      if (hdr.format !== "ELF" && !args.allow_non_elf) {
        throw new Error(`Dữ liệu không phải file ELF hợp lệ (phát hiện: ${hdr.format}). Đặt allow_non_elf=true nếu muốn bỏ qua.`);
      }
      const expectedArch = ABI_TO_ELF_ARCH[cleanAbi];
      const archMismatch = Boolean(expectedArch && hdr.machine && hdr.machine !== expectedArch);
      const q = await appendPatches(env, [{
        path: targetPath,
        action: action === "replace_so" ? "replace" : "add",
        encoding: "base64",
        content: cleanB64,
      }], args.summary || `${action} ${targetPath} (${bytes.length} bytes)`);
      return JSON.stringify({
        ok: true,
        action,
        path: targetPath,
        bytes: bytes.length,
        elf: hdr,
        expected_arch: expectedArch || null,
        arch_mismatch_warning: archMismatch ? `ABI '${cleanAbi}' cần '${expectedArch}' nhưng ELF là '${hdr.machine}'!` : null,
        bridge_limit_note: cleanB64.length > 200000 ? "Lưu ý: payload vượt 200k ký tự; nên đẩy qua GitHub Actions nếu app sync bị giới hạn." : null,
        queued_total: q.total,
      }, null, 2);
    }
    if (action === "delete_so") {
      if (!args.abi || !args.lib_name) throw new Error("Cần 'abi' và 'lib_name'.");
      const rawName = String(args.lib_name).trim().split("/").pop();
      const fileName = rawName.endsWith(".so") ? rawName : `lib${sanitizeLibName(rawName)}.so`;
      const targetPath = `lib/${String(args.abi).trim()}/${fileName}`;
      const q = await appendPatches(env, [{ path: targetPath, action: "delete", encoding: "utf8", content: "" }], args.summary || `Delete ${targetPath}`);
      return JSON.stringify({ ok: true, deleted: targetPath, queued_total: q.total }, null, 2);
    }
    if (action === "delete_abi") {
      if (!args.abi) throw new Error("Cần 'abi' để xóa cả thư mục ABI.");
      const sess = await ghGetJsonFile(ws, "session.json", env);
      const entries = Array.isArray(sess?.data?.entries) ? sess.data.entries : [];
      const prefix = `lib/${String(args.abi).trim()}/`;
      const targets = entries.map(String).filter(e => e.startsWith(prefix));
      if (!targets.length) return JSON.stringify({ ok: false, message: `Không tìm thấy file nào trong '${prefix}'.` }, null, 2);
      const q = await appendPatches(env, targets.map(p => ({ path: p, action: "delete", encoding: "utf8", content: "" })), args.summary || `Strip ABI ${args.abi} (${targets.length} files)`);
      return JSON.stringify({ ok: true, stripped_abi: args.abi, deleted_count: targets.length, files: targets, queued_total: q.total }, null, 2);
    }
    throw new Error(`action không hợp lệ: ${action}`);
  }

  if (name === "app_check_so_elf") {
    const bytes = await resolveBinaryBytes({ ...args, encoding: args.encoding || "base64" }, env);
    const hdr = parseBinaryHeaders(bytes);
    const inferredAbi = args.expected_abi || (args.path && (String(args.path).match(/lib\/([^/]+)\//i) || [])[1]) || null;
    const expectedArch = inferredAbi ? ABI_TO_ELF_ARCH[inferredAbi] : null;
    const matchesAbi = expectedArch && hdr.machine ? hdr.machine === expectedArch : null;
    return JSON.stringify({
      ok: true,
      path: args.path || null,
      is_elf: hdr.format === "ELF",
      header: hdr,
      expected_abi: inferredAbi,
      expected_arch: expectedArch,
      abi_match: matchesAbi,
    }, null, 2);
  }

  if (name === "app_create_ndk_project") {
    const files = buildNdkSoProject(
      args.name || "NexusNative",
      args.package_name || "com.nexus.nativeapp",
      args.lib_name || "native",
      args.abis || ["arm64-v8a", "armeabi-v7a", "x86_64"]
    );
    let pushed = null, queued = null;
    if (args.target_repo) {
      if (isProtectedStudioRepo(args.target_repo, env)) throw new Error("Không đẩy NDK project đè lên repo Studio MyMCMod. Hãy dùng github_create_repo tạo repo riêng.");
      pushed = await ghPutFilesAtomic(args.target_repo, files, `feat: scaffold Android NDK .so project (${args.name || "NexusNative"})`, env);
    }
    if (args.queue_as_patch || !args.target_repo) {
      queued = await appendPatches(env, files.map(f => ({ path: `nexus_ndk/${f.path}`, action: "add", encoding: "utf8", content: f.content })), `Add NDK .so project: ${args.name || "NexusNative"}`);
    }
    return JSON.stringify({ ok: true, files_generated: files.map(f => f.path), pushed, queued_total: queued?.total || 0 }, null, 2);
  }

  if (name === "app_generate_jni_stub") {
    const pair = buildJniStubPair(args.package_name, args.class_name, args.method_name, args.return_type || "String", args.params || []);
    return JSON.stringify({ ok: true, ...pair }, null, 2);
  }

  if (name === "app_queue_surgical_patch") {
    const p = safeEntryKey(args.path);
    const act = String(args.action || "");
    const allowed = ["replace_text", "regex_replace", "insert_before", "insert_after", "prepend", "append", "edit_lines"];
    if (!allowed.includes(act)) throw new Error(`action không hợp lệ: ${act}. Hỗ trợ: ${allowed.join(", ")}`);
    if (["replace_text", "regex_replace", "insert_before", "insert_after"].includes(act) && !args.find) {
      throw new Error(`Cần truyền 'find' (mốc văn bản/regex trong file gốc) cho action='${act}'.`);
    }
    const q = await appendPatches(env, [{
      path: p,
      action: act,
      encoding: "utf8",
      find: args.find,
      content: String(args.content ?? ""),
      replace_all: Boolean(args.replace_all),
      flags: args.flags || "g",
      start_line: args.start_line,
      end_line: args.end_line,
    }], args.summary || `Surgical ${act} on ${p}`);
    return JSON.stringify({
      ok: true,
      mode: "surgical_in_place",
      path: p,
      action: act,
      message: `Đã xếp bản vá phẫu thuật (${act}) cho '${p}'. App Android sẽ sửa trực tiếp trên file gốc đầy đủ mà không cắt xén hay ghi đè toàn bộ.`,
      queued_total: q.total,
    }, null, 2);
  }

  throw new Error(`Unknown tool: ${name}`);
}

// ---------- Router ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const expected = env.NEXUS_CONNECT_CODE || DEFAULT_CONNECT_CODE;

    // App <-> Worker Session Bridge
    if (url.pathname.startsWith("/api/session/")) {
      const parts = url.pathname.slice("/api/session/".length).split("/").filter(Boolean);
      const token = parts[0] || "";
      const sub = parts.slice(1).join("/");
      if (token !== expected) return jsonResp({ error: "Invalid Connect Code" }, 401);
      try {
        const ws = await ensureWorkspaceRepo(env);
        if (request.method === "GET" && sub === "") {
          const [sess, patches, reqs] = await Promise.all([ghGetJsonFile(ws, "session.json", env), ghGetJsonFile(ws, "patches.json", env), ghGetJsonFile(ws, "requests.json", env)]);
          return jsonResp({ ok: true, version: VERSION, workspace_repo: ws, session: sess?.data || null, pending_patches: patches?.data?.patches || [], read_requests: reqs?.data?.paths || [] });
        }
        if (request.method === "GET" && sub === "poll") {
          const t0 = Date.now();
          const [patches, reqs] = await Promise.all([
            ghGetJsonFile(ws, "patches.json", env),
            ghGetJsonFile(ws, "requests.json", env),
          ]);
          return jsonResp({
            ok: true,
            version: VERSION,
            workspace_repo: ws,
            fast_poll: true,
            elapsed_ms: Date.now() - t0,
            pending_patches_count: (patches?.data?.patches || []).length,
            read_requests: reqs?.data?.paths || [],
          });
        }
        if (request.method === "POST" && sub === "sync") {
          const t0 = Date.now();
          const body = await request.json();
          const entries = Array.isArray(body.entries) ? body.entries.slice(0, 4000) : [];
          const contentMap = body.entriesContent && typeof body.entriesContent === "object" ? body.entriesContent : {};
          const hashSeed = `${body.fileName || ""}|${body.fileSize || 0}|${body.entryCount || entries.length}|${Object.keys(contentMap).sort().map(k => k + ":" + String(contentMap[k] || "").length).join(",")}`;
          const newHash = computeFastHash(hashSeed);
          const prevHash = __sessionHashCache.get(ws);
          const skipPush = !body.force && prevHash === newHash;
          let syncedEntries = Object.keys(contentMap).slice(0, 12).map(safeEntryKey).filter(Boolean);
          if (!skipPush) {
            const filesToPush = [];
            syncedEntries = [];
            for (const [k, val] of Object.entries(contentMap).slice(0, 12)) {
              const clean = safeEntryKey(k);
              if (!clean) continue;
              syncedEntries.push(clean);
              filesToPush.push({ path: `files/${clean}`, content: String(val).slice(0, 120000) });
            }
            const sessionObj = {
              fileName: String(body.fileName || "unknown"),
              fileSize: Number(body.fileSize || 0),
              entryCount: Number(body.entryCount || entries.length),
              counts: body.counts || {},
              syncedEntries, entries,
              syncHash: newHash,
              updatedAt: new Date().toISOString(),
            };
            filesToPush.push({ path: "session.json", content: JSON.stringify(sessionObj, null, 2) });
            await ghPutFilesAtomic(ws, filesToPush, `sync: ${sessionObj.fileName}`, env);
            __sessionHashCache.set(ws, newHash);
          }
          const [patches, reqs] = await Promise.all([ghGetJsonFile(ws, "patches.json", env), ghGetJsonFile(ws, "requests.json", env)]);
          return jsonResp({
            ok: true,
            version: VERSION,
            workspace_repo: ws,
            fast_path: skipPush,
            elapsed_ms: Date.now() - t0,
            synced_entries: syncedEntries,
            pending_patches_count: (patches?.data?.patches || []).length,
            read_requests: reqs?.data?.paths || [],
          });
        }
        if (request.method === "POST" && sub === "upload-entries-batch") {
          const t0 = Date.now();
          const body = await request.json();
          const items = Array.isArray(body.items) ? body.items.slice(0, 20) : [];
          const files = [];
          const uploadedPaths = new Set();
          for (const it of items) {
            const clean = safeEntryKey(it.path);
            if (!clean) continue;
            uploadedPaths.add(clean);
            files.push({ path: `files/${clean}`, content: String(it.content || "").slice(0, 200000), encoding: it.encoding || "utf8" });
          }
          if (files.length) {
            const [reqs, sess] = await Promise.all([ghGetJsonFile(ws, "requests.json", env), ghGetJsonFile(ws, "session.json", env)]);
            if (reqs?.data?.paths) {
              files.push({ path: "requests.json", content: JSON.stringify({ paths: reqs.data.paths.filter(p => !uploadedPaths.has(safeEntryKey(p))), updatedAt: new Date().toISOString() }, null, 2) });
            }
            if (sess?.data) {
              const se = new Set(sess.data.syncedEntries || []);
              uploadedPaths.forEach(p => se.add(p));
              sess.data.syncedEntries = [...se];
              sess.data.updatedAt = new Date().toISOString();
              files.push({ path: "session.json", content: JSON.stringify(sess.data, null, 2) });
            }
            await ghPutFilesAtomic(ws, files, `batch-upload: ${uploadedPaths.size} entry(ies)`, env);
          }
          return jsonResp({ ok: true, version: VERSION, workspace_repo: ws, uploaded: [...uploadedPaths], elapsed_ms: Date.now() - t0 });
        }
        if (request.method === "POST" && sub === "upload-entry") {
          const body = await request.json();
          const clean = safeEntryKey(body.path);
          if (!clean) return jsonResp({ error: "Missing path" }, 400);
          const files = [{ path: `files/${clean}`, content: String(body.content || "").slice(0, 200000), encoding: body.encoding || "utf8" }];
          const reqs = await ghGetJsonFile(ws, "requests.json", env);
          if (reqs?.data?.paths) files.push({ path: "requests.json", content: JSON.stringify({ paths: reqs.data.paths.filter(p => safeEntryKey(p) !== clean), updatedAt: new Date().toISOString() }, null, 2) });
          const sess = await ghGetJsonFile(ws, "session.json", env);
          if (sess?.data) {
            const se = new Set(sess.data.syncedEntries || []); se.add(clean);
            sess.data.syncedEntries = [...se]; sess.data.updatedAt = new Date().toISOString();
            files.push({ path: "session.json", content: JSON.stringify(sess.data, null, 2) });
          }
          await ghPutFilesAtomic(ws, files, `upload-entry: ${clean}`, env);
          return jsonResp({ ok: true, version: VERSION, workspace_repo: ws, path: clean });
        }
        if (request.method === "GET" && sub === "patches") {
          const patches = await ghGetJsonFile(ws, "patches.json", env);
          return jsonResp({ ok: true, version: VERSION, patches: patches?.data?.patches || [] });
        }
        if (request.method === "POST" && sub === "patches/ack") {
          const body = await request.json();
          const ids = new Set(body.ids || []);
          const patches = await ghGetJsonFile(ws, "patches.json", env);
          const remain = (patches?.data?.patches || []).filter(p => !ids.has(p.id));
          await ghPutFilesAtomic(ws, [{ path: "patches.json", content: JSON.stringify({ patches: remain, updatedAt: new Date().toISOString() }, null, 2) }], `ack ${ids.size} patch(es)`, env);
          return jsonResp({ ok: true, version: VERSION, remaining: remain.length });
        }
        return jsonResp({ ok: false, error: "Unknown session route", version: VERSION }, 404);
      } catch (err) {
        return jsonResp({ ok: false, version: VERSION, error: err.message }, 500);
      }
    }

    // MCP Streamable HTTP
    const prefix = "/api/mcp/";
    if (!url.pathname.startsWith(prefix)) {
      if (url.pathname === "/" || url.pathname === "/health") {
        return jsonResp({ ok: true, service: "nexus-studio-mcp", version: VERSION, tools: TOOLS.length });
      }
      return jsonResp({ ok: false, error: `Unknown route: ${url.pathname}`, version: VERSION }, 404);
    }
    const token = url.pathname.slice(prefix.length).trim();
    if (token !== expected) return jsonResp({ error: "Invalid Connect Code" }, 401);
    if (request.method === "GET") return jsonResp({ ok: true, protocol: "mcp", server: "nexus-studio-mcp", version: VERSION, tools: TOOLS.map(t => t.name) });

    let body = {};
    try { body = await request.json(); } catch (_) { return jsonResp({ error: "Invalid JSON" }, 400); }
    const id = body.id ?? null, method = body.method || "", params = body.params || {};
    if (method === "notifications/initialized") return new Response(null, { status: 202, headers: CORS });
    if (method === "initialize") return jsonResp({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "nexus-studio-mcp", version: VERSION } } });
    if (method === "tools/list") return jsonResp({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      try { return mcpText(id, await runTool(params.name, params.arguments || {}, env), false); }
      catch (err) { return mcpText(id, `Tool error (${params.name}): ${err.message}`, true); }
    }
    return jsonResp({ jsonrpc: "2.0", id, result: {} });
  },
};

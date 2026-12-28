/**
 * Nexus AI Studio — Autonomous Universal MCP Server v3.0 (Cloudflare Worker)
 *
 * Features:
 *  - Full MCP Streamable HTTP (JSON-RPC 2.0): initialize, tools/list, tools/call
 *  - Live App <-> Worker <-> Gemini session bridge (via auto-created private GitHub repo `nexus-workspace`,
 *    reusing your existing GITHUB_TOKEN — zero extra Cloudflare KV setup needed!)
 *  - Studio Repo Safety Guard: blocks accidental overwrites of `MyMCMod` (Nexus Studio repo)
 *  - Universal repo creation & CI build templates:
 *      android_apk, android_overlay_mod, minecraft_java_mod, minecraft_bedrock_addon,
 *      web_app, python_cli, node_js
 *  - Atomic GitHub commits + build status + artifact listing
 *
 * Worker Secrets (Cloudflare -> Settings -> Variables and Secrets):
 *   GITHUB_TOKEN       = ghp_... (required; scopes: repo, workflow)
 *   NEXUS_CONNECT_CODE = nx_...  (optional; defaults to Studio Connect Code)
 *   STUDIO_REPO        = owner/MyMCMod (optional; protects Studio repo from accidental mod pushes)
 *   WORKSPACE_REPO     = nexus-workspace (optional; bridge repo name)
 */
const DEFAULT_CONNECT_CODE = "nx_5VvfGm1bwCpNIfkJtdbtd8ZiK11sIwfAntxSKvMj";
const DEFAULT_WORKSPACE_REPO_NAME = "nexus-workspace";
const DEFAULT_STUDIO_REPO_KEYWORD = "mymcmod";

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
    "User-Agent": "Nexus-MCP-Worker/3.0",
    "Content-Type": "application/json",
  };
}

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function fromBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

// ---------- Validation & Auto-fix ----------
function validateCode(filename, code) {
  const issues = [];
  const lower = (filename || "").toLowerCase();
  const text = String(code || "");

  if (lower.endsWith(".json") || lower.endsWith(".mcmeta")) {
    try { JSON.parse(text); } catch (e) { issues.push(`JSON syntax error: ${e.message}`); }
    if (/,\s*[\]}]/.test(text)) issues.push("Trailing comma detected before } or ].");
  }
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
    if (/\t/.test(text)) issues.push("YAML contains TAB characters (use 2 spaces).");
    if (!/^name:/m.test(text)) issues.push("Missing 'name:' field in YAML.");
    if (lower.includes(".github/workflows/")) {
      if (!/^on:/m.test(text)) issues.push("Missing 'on:' trigger in workflow YAML.");
      if (!/^jobs:/m.test(text)) issues.push("Missing 'jobs:' block in workflow YAML.");
      if (!/steps:/m.test(text)) issues.push("Missing 'steps:' list in workflow YAML.");
    }
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".ts") || lower.endsWith(".java") || lower.endsWith(".kt")) {
    const opens = (text.match(/\{/g) || []).length;
    const closes = (text.match(/\}/g) || []).length;
    if (opens !== closes) issues.push(`Brace mismatch: { (${opens}) vs } (${closes}).`);
    const pOpen = (text.match(/\(/g) || []).length;
    const pClose = (text.match(/\)/g) || []).length;
    if (pOpen !== pClose) issues.push(`Parenthesis mismatch: ( (${pOpen}) vs ) (${pClose}).`);
    if (lower.endsWith(".js") && /<\/script>/i.test(text)) {
      issues.push("Literal </script> inside JS string — escape as <\\/script>.");
    }
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    if (!/<\/html>/i.test(text)) issues.push("Missing closing </html> tag.");
    if (/<body/i.test(text) && !/<\/body>/i.test(text)) issues.push("Missing closing </body> tag.");
    const scOpen = (text.match(/<script\b/gi) || []).length;
    const scClose = (text.match(/<\/script>/gi) || []).length;
    if (scOpen !== scClose) issues.push(`Script tag mismatch: <script> (${scOpen}) vs </script> (${scClose}).`);
  }
  if (lower.endsWith(".xml")) {
    if (/<manifest\b/i.test(text) && !/<\/manifest>/i.test(text)) issues.push("Missing closing </manifest> tag.");
    if (/<resources\b/i.test(text) && !/<\/resources>/i.test(text)) issues.push("Missing closing </resources> tag.");
  }
  return { ok: issues.length === 0, filename, issue_count: issues.length, issues };
}

function autoFixCode(filename, code) {
  let fixed = String(code || "");
  const changes = [];
  const lower = (filename || "").toLowerCase();

  if (lower.endsWith(".json")) {
    const noComma = fixed.replace(/,\s*([}\]])/g, "$1");
    if (noComma !== fixed) { fixed = noComma; changes.push("Removed trailing commas."); }
  }
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) {
    const noTabs = fixed.replace(/\t/g, "  ");
    if (noTabs !== fixed) { fixed = noTabs; changes.push("Converted TABs to 2 spaces."); }
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    const escaped = fixed.replace(/<\/script>/gi, "<\\/script>");
    if (escaped !== fixed) { fixed = escaped; changes.push("Escaped </script>."); }
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    if (/<body/i.test(fixed) && !/<\/body>/i.test(fixed)) { fixed += "\n</body>"; changes.push("Added </body>."); }
    if (!/<\/html>/i.test(fixed)) { fixed += "\n</html>"; changes.push("Added </html>."); }
  }
  return { changes, validation_after_fix: validateCode(filename, fixed), fixed_code: fixed };
}

// ---------- GitHub Helpers & Workspace Relay ----------
async function getGhUser(env, overrideToken) {
  const r = await fetch("https://api.github.com/user", { headers: ghHeaders(env, overrideToken) });
  if (!r.ok) throw new Error(`GitHub /user HTTP ${r.status}: ${await r.text()}`);
  return await r.json();
}

async function ensureWorkspaceRepo(env, overrideToken) {
  const h = ghHeaders(env, overrideToken);
  const wsName = env.WORKSPACE_REPO || DEFAULT_WORKSPACE_REPO_NAME;
  if (wsName.includes("/")) return wsName;
  const user = await getGhUser(env, overrideToken);
  const full = `${user.login}/${wsName}`;
  const check = await fetch(`https://api.github.com/repos/${full}`, { headers: h });
  if (check.ok) return full;

  const create = await fetch("https://api.github.com/user/repos", {
    method: "POST",
    headers: h,
    body: JSON.stringify({
      name: wsName,
      description: "Nexus AI Studio <-> MCP Worker live session & patch relay",
      private: true,
      auto_init: true,
    }),
  });
  if (!create.ok) throw new Error(`Cannot create workspace repo ${full}: HTTP ${create.status} ${await create.text()}`);
  return full;
}

async function ghGetJsonFile(repo, path, env, branch = "main", overrideToken) {
  const h = ghHeaders(env, overrideToken);
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path.replace(/^\/+/, "")}?ref=${encodeURIComponent(branch)}`, { headers: h });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Read ${path} HTTP ${r.status}: ${await r.text()}`);
  const data = await r.json();
  if (!data.content) return null;
  return { sha: data.sha, data: JSON.parse(fromBase64Utf8(data.content)) };
}

async function ghGetTextFile(repo, path, env, branch = "main", overrideToken) {
  const h = ghHeaders(env, overrideToken);
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path.replace(/^\/+/, "")}?ref=${encodeURIComponent(branch)}`, { headers: h });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Read ${path} HTTP ${r.status}: ${await r.text()}`);
  const data = await r.json();
  if (data.content) return fromBase64Utf8(data.content);
  return null;
}

async function ghPutFilesAtomic(repo, files, message, env, branch = "main", overrideToken) {
  const h = ghHeaders(env, overrideToken);
  const api = `https://api.github.com/repos/${repo}`;
  const refRes = await fetch(`${api}/git/ref/heads/${branch}`, { headers: h });
  if (!refRes.ok) throw new Error(`Cannot read branch ${branch} in ${repo}: HTTP ${refRes.status}`);
  const headSha = (await refRes.json()).object.sha;

  const cRes = await fetch(`${api}/git/commits/${headSha}`, { headers: h });
  if (!cRes.ok) throw new Error(`Cannot read head commit: HTTP ${cRes.status}`);
  const baseTree = (await cRes.json()).tree.sha;

  const tree = [];
  const validations = [];
  for (const f of files) {
    const cleanPath = String(f.path || "").replace(/^\/+/, "");
    if (!cleanPath) continue;
    const isB64 = f.encoding === "base64";
    if (!isB64) validations.push(validateCode(cleanPath, f.content));
    const bRes = await fetch(`${api}/git/blobs`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        content: isB64 ? String(f.content || "").replace(/\s+/g, "") : toBase64Utf8(f.content),
        encoding: "base64",
      }),
    });
    if (!bRes.ok) throw new Error(`Blob upload failed for ${cleanPath}: HTTP ${bRes.status}`);
    tree.push({ path: cleanPath, mode: "100644", type: "blob", sha: (await bRes.json()).sha });
  }
  if (!tree.length) return { ok: true, commit: headSha, files_pushed: 0, branch, pre_push_validations: [] };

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
    body: JSON.stringify({ message: message || `Atomic update ${tree.length} file(s) via Nexus MCP v3`, tree: newTreeSha, parents: [headSha] }),
  });
  if (!ncRes.ok) throw new Error(`Commit failed: HTTP ${ncRes.status}`);
  const newCommitSha = (await ncRes.json()).sha;

  const pRes = await fetch(`${api}/git/refs/heads/${branch}`, {
    method: "PATCH",
    headers: h,
    body: JSON.stringify({ sha: newCommitSha }),
  });
  if (!pRes.ok) throw new Error(`Ref update failed: HTTP ${pRes.status}`);

  return { ok: true, commit: newCommitSha, files_pushed: tree.length, branch, pre_push_validations: validations };
}

function isProtectedStudioRepo(repo, env) {
  const configured = (env.STUDIO_REPO || "").trim().toLowerCase();
  const r = String(repo || "").trim().toLowerCase();
  if (configured && r === configured) return true;
  if (r.endsWith("/" + DEFAULT_STUDIO_REPO_KEYWORD)) return true;
  return false;
}

function safeEntryKey(entryPath) {
  return String(entryPath || "").replace(/^\/+/, "").replace(/\.\./g, "_");
}

// ---------- Universal Project Build Templates ----------
function getBuildTemplate(template, name = "NexusProject", packageName = "com.nexus.mod") {
  const safeName = String(name || "NexusProject").replace(/[^a-zA-Z0-9._-]/g, "");
  const safePkg = String(packageName || "com.nexus.mod").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const pkgPath = safePkg.replace(/\./g, "/");

  if (template === "android_apk" || template === "android_overlay_mod") {
    const isOverlay = template === "android_overlay_mod";
    return [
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
      {
        path: "settings.gradle",
        content: `pluginManagement {\n  repositories {\n    google()\n    mavenCentral()\n    gradlePluginPortal()\n  }\n}\ndependencyResolutionManagement {\n  repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\nrootProject.name = "${safeName}"\ninclude ':app'\n`,
      },
      {
        path: "build.gradle",
        content: `plugins {\n  id 'com.android.application' version '8.5.0' apply false\n}\n`,
      },
      {
        path: "gradle.properties",
        content: `org.gradle.jvmargs=-Xmx2048m\nandroid.useAndroidX=false\nandroid.nonTransitiveRClass=true\n`,
      },
      {
        path: "app/build.gradle",
        content: `plugins { id 'com.android.application' }\nandroid {\n  namespace '${safePkg}'\n  compileSdk 34\n  defaultConfig {\n    applicationId "${safePkg}"\n    minSdk 24\n    targetSdk 34\n    versionCode 1\n    versionName "1.0"\n  }\n  compileOptions {\n    sourceCompatibility JavaVersion.VERSION_17\n    targetCompatibility JavaVersion.VERSION_17\n  }\n}\n`,
      },
      {
        path: "app/src/main/AndroidManifest.xml",
        content: `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n${isOverlay ? '  <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />\n' : ""}  <application android:label="${safeName}" android:theme="@android:style/Theme.Material.NoActionBar">\n    <activity android:name=".MainActivity" android:exported="true">\n      <intent-filter>\n        <action android:name="android.intent.action.MAIN" />\n        <category android:name="android.intent.category.LAUNCHER" />\n      </intent-filter>\n    </activity>\n  </application>\n</manifest>\n`,
      },
      {
        path: `app/src/main/java/${pkgPath}/MainActivity.java`,
        content: `package ${safePkg};\nimport android.app.Activity;\nimport android.os.Bundle;\nimport android.widget.TextView;\npublic class MainActivity extends Activity {\n  @Override protected void onCreate(Bundle b) {\n    super.onCreate(b);\n    TextView tv = new TextView(this);\n    tv.setText("${safeName} ready");\n    tv.setTextSize(20);\n    tv.setPadding(48, 96, 48, 48);\n    setContentView(tv);\n  }\n}\n`,
      },
    ];
  }

  if (template === "minecraft_bedrock_addon") {
    return [
      {
        path: ".github/workflows/build.yml",
        content: `name: Build Minecraft Bedrock Addon
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  pack:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Validate JSON manifests
        run: python3 -c "import glob,json; [json.load(open(f)) for f in glob.glob('**/*.json', recursive=True)]"
      - name: Package .mcaddon
        run: zip -r ${safeName}.mcaddon behavior_pack resource_pack 2>/dev/null || zip -r ${safeName}.mcaddon . -x ".git/*" ".github/*"
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-mcaddon
          path: ${safeName}.mcaddon
`,
      },
      {
        path: "behavior_pack/manifest.json",
        content: JSON.stringify({
          format_version: 2,
          header: { name: `${safeName} BP`, description: "Created via Nexus MCP", uuid: "11111111-1111-4111-8111-111111111111", version: [1, 0, 0], min_engine_version: [1, 20, 0] },
          modules: [{ type: "data", uuid: "22222222-2222-4222-8222-222222222222", version: [1, 0, 0] }],
        }, null, 2),
      },
      {
        path: "resource_pack/manifest.json",
        content: JSON.stringify({
          format_version: 2,
          header: { name: `${safeName} RP`, description: "Created via Nexus MCP", uuid: "33333333-3333-4333-8333-333333333333", version: [1, 0, 0], min_engine_version: [1, 20, 0] },
          modules: [{ type: "resources", uuid: "44444444-4444-4444-8444-444444444444", version: [1, 0, 0] }],
        }, null, 2),
      },
    ];
  }

  if (template === "minecraft_java_mod") {
    return [
      {
        path: ".github/workflows/build.yml",
        content: `name: Build Minecraft Java Mod (.jar)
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
          java-version: '21'
      - uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.10'
      - name: Build JAR
        run: gradle build --no-daemon
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-jar
          path: build/libs/*.jar
`,
      },
      {
        path: "build.gradle",
        content: `plugins { id 'java' }\ngroup = '${safePkg}'\nversion = '1.0.0'\njava { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\n`,
      },
      {
        path: "settings.gradle",
        content: `rootProject.name = '${safeName}'\n`,
      },
      {
        path: "src/main/resources/fabric.mod.json",
        content: JSON.stringify({
          schemaVersion: 1,
          id: safeName.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
          version: "1.0.0",
          name: safeName,
          environment: "*",
        }, null, 2),
      },
    ];
  }

  if (template === "python_cli") {
    return [
      {
        path: ".github/workflows/build.yml",
        content: `name: Build Python Project
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - name: Syntax check & test
        run: python3 -m compileall -q .
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-python
          path: |
            *.py
            requirements.txt
`,
      },
      { path: "main.py", content: `print("${safeName} ready")\n` },
    ];
  }

  if (template === "node_js") {
    return [
      {
        path: ".github/workflows/build.yml",
        content: `name: Build Node.js Project
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - name: Install & check
        run: |
          if [ -f package.json ]; then npm install; fi
          if [ -f index.js ]; then node --check index.js; fi
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-node
          path: |
            *.js
            package.json
`,
      },
      { path: "index.js", content: `console.log("${safeName} ready");\n` },
      { path: "package.json", content: JSON.stringify({ name: safeName.toLowerCase(), version: "1.0.0", main: "index.js" }, null, 2) },
    ];
  }

  // Default: web_app
  return [
    {
      path: ".github/workflows/build.yml",
      content: `name: Build Web App
on:
  push:
    branches: [ main, master ]
  workflow_dispatch:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Check HTML files
        run: ls -la
      - uses: actions/upload-artifact@v4
        with:
          name: ${safeName}-web
          path: |
            *.html
            *.css
            *.js
`,
    },
    { path: "index.html", content: `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeName}</title></head><body><h1>${safeName}</h1></body></html>` },
  ];
}

// ---------- MCP Tool Definitions (16 tools) ----------
const TOOLS = [
  {
    name: "ping",
    description: "Check Nexus MCP v3.0 server health, GitHub token status, and active workspace bridge.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "app_get_session",
    description: "Inspect what APK/JAR/ZIP/mcaddon file is currently loaded inside the user's Nexus AI Studio Android app! Always call this FIRST when the user asks about the file they loaded in the app.",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", description: "Optional substring filter for entry paths (e.g. manifest, .so, .dex, .js)" },
        limit: { type: "number", description: "Max entries to return (default 150, max 500)" },
      },
    },
  },
  {
    name: "app_read_entry",
    description: "Read the content of a file inside the APK/JAR/ZIP currently loaded in the Nexus AI Studio app. If the app hasn't uploaded that entry yet, it automatically queues a read request so the app sends it on next sync.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Exact entry path inside the loaded archive (e.g. AndroidManifest.xml or behavior_pack/manifest.json)" },
      },
      required: ["path"],
    },
  },
  {
    name: "app_queue_patch",
    description: "Queue file edits, additions, or deletions to be applied directly inside the APK/JAR/ZIP loaded in the user's Nexus AI Studio Android app (native streaming ZipFile repack on-device).",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Short description of what this patch changes" },
        patches: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Entry path inside the archive" },
              action: { type: "string", enum: ["replace", "add", "delete"], description: "Patch action" },
              content: { type: "string", description: "UTF-8 text content (for replace/add when encoding=utf8)" },
              encoding: { type: "string", enum: ["utf8", "base64"], description: "Default utf8" },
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
    description: "Clear stale read requests or pending patches in the Nexus workspace bridge.",
    inputSchema: {
      type: "object",
      properties: {
        clear_patches: { type: "boolean" },
        clear_requests: { type: "boolean" },
      },
    },
  },
  {
    name: "github_create_repo",
    description: "Create a brand-new GitHub repository for a new mod/app/tool/web project (NEVER overwrite the MyMCMod Studio repo!) and optionally seed it with a ready-to-build CI workflow template.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "New repo name, e.g. my-mc-modmenu" },
        description: { type: "string" },
        private: { type: "boolean" },
        template: {
          type: "string",
          enum: ["android_apk", "android_overlay_mod", "minecraft_java_mod", "minecraft_bedrock_addon", "web_app", "python_cli", "node_js"],
          description: "Optional starter project + GitHub Actions CI build template",
        },
        package_name: { type: "string", description: "Optional Java/Android package name, e.g. com.user.modmenu" },
      },
      required: ["name"],
    },
  },
  {
    name: "github_init_build_template",
    description: "Add a working GitHub Actions build workflow & starter files to an existing non-Studio repository (supports android_apk, android_overlay_mod, minecraft_java_mod, minecraft_bedrock_addon, web_app, python_cli, node_js).",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/repo" },
        template: {
          type: "string",
          enum: ["android_apk", "android_overlay_mod", "minecraft_java_mod", "minecraft_bedrock_addon", "web_app", "python_cli", "node_js"],
        },
        name: { type: "string" },
        package_name: { type: "string" },
        branch: { type: "string" },
      },
      required: ["repo", "template"],
    },
  },
  {
    name: "validate_code",
    description: "Statically validate HTML, JS, JSON, XML, Java/Kotlin, or YAML before pushing.",
    inputSchema: {
      type: "object",
      properties: { filename: { type: "string" }, code: { type: "string" } },
      required: ["filename", "code"],
    },
  },
  {
    name: "auto_fix_code",
    description: "Fix common minor syntax errors (trailing JSON commas, YAML tabs, unescaped </script>, missing closing tags) and re-validate.",
    inputSchema: {
      type: "object",
      properties: { filename: { type: "string" }, code: { type: "string" } },
      required: ["filename", "code"],
    },
  },
  {
    name: "fetch_url_text",
    description: "Fetch a public HTTPS webpage or docs URL to research APIs, versions, or build errors.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
  },
  {
    name: "github_list_repos",
    description: "List GitHub repositories accessible to GITHUB_TOKEN.",
    inputSchema: { type: "object", properties: { token: { type: "string" } } },
  },
  {
    name: "github_list_files",
    description: "List files and folders inside a GitHub repo directory.",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" }, path: { type: "string" }, branch: { type: "string" }, token: { type: "string" } },
      required: ["repo"],
    },
  },
  {
    name: "github_read_file",
    description: "Read full UTF-8 content of a file in a GitHub repo.",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" }, path: { type: "string" }, branch: { type: "string" }, token: { type: "string" } },
      required: ["repo", "path"],
    },
  },
  {
    name: "github_push_atomic",
    description: "Push 1 or more files to a GitHub repo in ONE atomic commit (1 build only). PROTECTED: refuses to overwrite the Nexus Studio repo (MyMCMod) unless allow_studio_overwrite=true.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        branch: { type: "string" },
        message: { type: "string" },
        allow_studio_overwrite: { type: "boolean", description: "Set true ONLY when intentionally updating Nexus AI Studio itself." },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
              encoding: { type: "string", enum: ["utf8", "base64"] },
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
    description: "Fetch latest GitHub Actions runs, step pass/fail details, AND downloadable artifact metadata.",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" }, limit: { type: "number" }, token: { type: "string" } },
      required: ["repo"],
    },
  },
  {
    name: "github_trigger_build",
    description: "Manually dispatch a GitHub Actions workflow.",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string" }, workflow: { type: "string" }, branch: { type: "string" }, token: { type: "string" } },
      required: ["repo", "workflow"],
    },
  },
];

// ---------- Tool Runner ----------
async function runTool(name, args, env) {
  if (name === "ping") {
    return JSON.stringify({
      ok: true,
      service: "nexus-studio-mcp",
      version: "3.0.0",
      github_token_configured: Boolean(env.GITHUB_TOKEN),
      workspace_repo_name: env.WORKSPACE_REPO || DEFAULT_WORKSPACE_REPO_NAME,
      tools_count: TOOLS.length,
    }, null, 2);
  }

  if (name === "app_get_session") {
    const ws = await ensureWorkspaceRepo(env);
    const sess = await ghGetJsonFile(ws, "session.json", env);
    if (!sess) {
      return JSON.stringify({
        ok: false,
        message: "Chưa có file nào được đồng bộ từ app Nexus AI Studio. Mở app -> tab Edit -> nạp file .apk/.jar/.zip (hoặc bấm nút Đồng bộ MCP).",
        workspace_repo: ws,
      }, null, 2);
    }
    const filter = String(args.filter || "").toLowerCase();
    const limit = Math.min(Number(args.limit) || 150, 500);
    const allEntries = Array.isArray(sess.data.entries) ? sess.data.entries : [];
    const matched = filter ? allEntries.filter(e => String(e).toLowerCase().includes(filter)) : allEntries;
    const patches = await ghGetJsonFile(ws, "patches.json", env);
    const reqs = await ghGetJsonFile(ws, "requests.json", env);
    return JSON.stringify({
      ok: true,
      workspace_repo: ws,
      file_name: sess.data.fileName,
      file_size: sess.data.fileSize,
      updated_at: sess.data.updatedAt,
      entry_count: sess.data.entryCount,
      counts: sess.data.counts,
      synced_entries: sess.data.syncedEntries || [],
      pending_patches: (patches?.data?.patches || []).length,
      pending_read_requests: (reqs?.data?.paths || []),
      entries_matched: matched.length,
      entries_sample: matched.slice(0, limit),
    }, null, 2);
  }

  if (name === "app_read_entry") {
    const ws = await ensureWorkspaceRepo(env);
    const p = safeEntryKey(args.path);
    const content = await ghGetTextFile(ws, `files/${p}`, env);
    if (content !== null) {
      return JSON.stringify({ ok: true, path: p, source: "synced_cache", content: content.slice(0, 60000) }, null, 2);
    }
    // Queue read request so the Android app uploads this entry on next sync!
    const existing = await ghGetJsonFile(ws, "requests.json", env);
    const paths = new Set(existing?.data?.paths || []);
    paths.add(p);
    await ghPutFilesAtomic(
      ws,
      [{ path: "requests.json", content: JSON.stringify({ paths: [...paths], updatedAt: new Date().toISOString() }, null, 2) }],
      `Request entry: ${p}`,
      env
    );
    return JSON.stringify({
      ok: false,
      queued: true,
      path: p,
      message: `Tệp '${p}' chưa được app gửi lên. Đã đưa vào hàng chờ yêu cầu — bảo người dùng bấm 'Đồng bộ' trong tab Edit của Nexus Studio để app gửi tệp này lên rồi gọi lại app_read_entry.`,
    }, null, 2);
  }

  if (name === "app_queue_patch") {
    const ws = await ensureWorkspaceRepo(env);
    const existing = await ghGetJsonFile(ws, "patches.json", env);
    const list = Array.isArray(existing?.data?.patches) ? existing.data.patches : [];
    const batchId = `p_${Date.now()}`;
    const added = (args.patches || []).map((pt, i) => ({
      id: `${batchId}_${i}`,
      path: safeEntryKey(pt.path),
      action: pt.action || "replace",
      encoding: pt.encoding || "utf8",
      content: pt.content ?? "",
      summary: args.summary || "",
      createdAt: new Date().toISOString(),
    }));
    const merged = [...list, ...added];
    await ghPutFilesAtomic(
      ws,
      [{ path: "patches.json", content: JSON.stringify({ patches: merged, updatedAt: new Date().toISOString() }, null, 2) }],
      `Queue ${added.length} patch(es): ${args.summary || "AI edit"}`,
      env
    );
    return JSON.stringify({
      ok: true,
      workspace_repo: ws,
      queued_count: added.length,
      total_pending: merged.length,
      instruction: "Bảo người dùng mở tab Edit trong app Nexus Studio v9.0 -> bấm 'Áp dụng bản vá AI' để vá trực tiếp vào file đã nạp (chạy streaming ZipFile gốc nên không tràn RAM).",
    }, null, 2);
  }

  if (name === "app_clear_session") {
    const ws = await ensureWorkspaceRepo(env);
    const files = [];
    if (args.clear_patches !== false) files.push({ path: "patches.json", content: JSON.stringify({ patches: [], updatedAt: new Date().toISOString() }, null, 2) });
    if (args.clear_requests !== false) files.push({ path: "requests.json", content: JSON.stringify({ paths: [], updatedAt: new Date().toISOString() }, null, 2) });
    await ghPutFilesAtomic(ws, files, "Clear Nexus workspace queues", env);
    return JSON.stringify({ ok: true, workspace_repo: ws, cleared: files.map(f => f.path) }, null, 2);
  }

  if (name === "github_create_repo") {
    const h = ghHeaders(env);
    const cleanName = String(args.name || "").trim().replace(/[^a-zA-Z0-9._-]/g, "-");
    if (!cleanName) throw new Error("Tên repo không hợp lệ.");
    if (cleanName.toLowerCase() === DEFAULT_STUDIO_REPO_KEYWORD) {
      throw new Error("Không tạo trùng tên repo Studio 'MyMCMod'. Hãy đặt tên riêng cho mod/app mới.");
    }
    const r = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        name: cleanName,
        description: args.description || "Created via Nexus MCP v3.0",
        private: Boolean(args.private),
        auto_init: true,
      }),
    });
    if (!r.ok) throw new Error(`Create repo failed HTTP ${r.status}: ${await r.text()}`);
    const created = await r.json();
    let seeded = null;
    if (args.template) {
      // Small delay for GitHub default branch init
      await new Promise(res => setTimeout(res, 1200));
      const files = getBuildTemplate(args.template, cleanName, args.package_name || `com.nexus.${cleanName.toLowerCase().replace(/[^a-z0-9]/g, "") || "app"}`);
      seeded = await ghPutFilesAtomic(created.full_name, files, `init: ${args.template} template via Nexus MCP v3`, env, created.default_branch || "main");
    }
    return JSON.stringify({
      ok: true,
      full_name: created.full_name,
      html_url: created.html_url,
      default_branch: created.default_branch,
      template_applied: args.template || null,
      seeded,
    }, null, 2);
  }

  if (name === "github_init_build_template") {
    if (isProtectedStudioRepo(args.repo, env)) {
      throw new Error(`Repo '${args.repo}' là repo app Nexus AI Studio. Không khởi tạo template đè lên Studio — hãy gọi github_create_repo để tạo repo mới!`);
    }
    const files = getBuildTemplate(args.template, args.name || args.repo.split("/")[1], args.package_name);
    const res = await ghPutFilesAtomic(args.repo, files, `init: add ${args.template} build template`, env, args.branch || "main");
    return JSON.stringify({ ...res, template: args.template }, null, 2);
  }

  if (name === "validate_code") return JSON.stringify(validateCode(args.filename, args.code), null, 2);
  if (name === "auto_fix_code") return JSON.stringify(autoFixCode(args.filename, args.code), null, 2);

  if (name === "fetch_url_text") {
    const target = String(args.url || "");
    if (!target.startsWith("https://")) throw new Error("Chỉ hỗ trợ URL bắt đầu bằng https://");
    const r = await fetch(target, { headers: { "User-Agent": "Nexus-MCP-Worker/3.0" } });
    const raw = await r.text();
    const clean = raw.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 12000);
    return `HTTP ${r.status}\n\n${clean}`;
  }

  if (name === "github_list_repos") {
    const r = await fetch("https://api.github.com/user/repos?per_page=50&sort=updated", { headers: ghHeaders(env, args.token) });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const repos = await r.json();
    return JSON.stringify(repos.map(x => ({ full_name: x.full_name, default_branch: x.default_branch, private: x.private, updated_at: x.updated_at })), null, 2);
  }

  if (name === "github_list_files") {
    const ref = args.branch ? `?ref=${encodeURIComponent(args.branch)}` : "";
    const p = (args.path || "").replace(/^\/+/, "");
    const r = await fetch(`https://api.github.com/repos/${args.repo}/contents/${p}${ref}`, { headers: ghHeaders(env, args.token) });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const data = await r.json();
    const arr = Array.isArray(data) ? data : [data];
    return JSON.stringify(arr.map(x => ({ name: x.name, path: x.path, type: x.type, size: x.size })), null, 2);
  }

  if (name === "github_read_file") {
    const text = await ghGetTextFile(args.repo, args.path, env, args.branch || "main", args.token);
    if (text === null) throw new Error(`Không tìm thấy file ${args.path} trong ${args.repo}`);
    return text;
  }

  if (name === "github_push_atomic") {
    if (isProtectedStudioRepo(args.repo, env) && !args.allow_studio_overwrite) {
      throw new Error(
        `BỊ CHẶN AN TOÀN: '${args.repo}' là repo chứa app Nexus AI Studio. ` +
        `Để build mod/app/tool riêng mà KHÔNG build lại Studio, hãy gọi 'github_create_repo' tạo repo mới rồi đẩy vào đó. ` +
        `(Chỉ truyền allow_studio_overwrite=true khi thật sự muốn cập nhật app Nexus Studio.)`
      );
    }
    const res = await ghPutFilesAtomic(args.repo, args.files || [], args.message, env, args.branch || "main", args.token);
    return JSON.stringify(res, null, 2);
  }

  if (name === "github_get_build_status") {
    const h = ghHeaders(env, args.token);
    const limit = Math.min(Number(args.limit) || 5, 10);
    const r = await fetch(`https://api.github.com/repos/${args.repo}/actions/runs?per_page=${limit}`, { headers: h });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}: ${await r.text()}`);
    const data = await r.json();
    const out = [];
    for (const run of (data.workflow_runs || []).slice(0, limit)) {
      const [jr, ar] = await Promise.all([
        fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${run.id}/jobs`, { headers: h }),
        fetch(`https://api.github.com/repos/${args.repo}/actions/runs/${run.id}/artifacts`, { headers: h }),
      ]);
      const failedSteps = [];
      if (jr.ok) {
        const jData = await jr.json();
        for (const j of (jData.jobs || [])) {
          for (const st of (j.steps || [])) {
            if (st.conclusion === "failure") failedSteps.push(`${j.name} -> ${st.name}`);
          }
        }
      }
      let artifacts = [];
      if (ar.ok) {
        const aData = await ar.json();
        artifacts = (aData.artifacts || []).map(a => ({ name: a.name, size_bytes: a.size_in_bytes, expired: a.expired }));
      }
      out.push({ id: run.id, name: run.name, run_number: run.run_number, status: run.status, conclusion: run.conclusion, branch: run.head_branch, url: run.html_url, failed_steps: failedSteps, artifacts });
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

// ---------- HTTP Router ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    const expected = env.NEXUS_CONNECT_CODE || DEFAULT_CONNECT_CODE;

    // 1. Live App <-> Worker Session Bridge Routes
    //    /api/session/<code>[/sync|/upload-entry|/patches|/patches/ack]
    if (url.pathname.startsWith("/api/session/")) {
      const rest = url.pathname.slice("/api/session/".length);
      const parts = rest.split("/").filter(Boolean);
      const token = parts[0] || "";
      const sub = parts.slice(1).join("/");
      if (token !== expected) return jsonResp({ error: "Invalid Connect Code" }, 401);

      try {
        const ws = await ensureWorkspaceRepo(env);

        if (request.method === "GET" && sub === "") {
          const [sess, patches, reqs] = await Promise.all([
            ghGetJsonFile(ws, "session.json", env),
            ghGetJsonFile(ws, "patches.json", env),
            ghGetJsonFile(ws, "requests.json", env),
          ]);
          return jsonResp({
            ok: true,
            workspace_repo: ws,
            session: sess?.data || null,
            pending_patches: patches?.data?.patches || [],
            read_requests: reqs?.data?.paths || [],
          });
        }

        if (request.method === "POST" && sub === "sync") {
          const body = await request.json();
          const entries = Array.isArray(body.entries) ? body.entries.slice(0, 4000) : [];
          const contentMap = body.entriesContent && typeof body.entriesContent === "object" ? body.entriesContent : {};
          const syncedEntries = [];
          const filesToPush = [];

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
            syncedEntries,
            entries,
            updatedAt: new Date().toISOString(),
          };
          filesToPush.push({ path: "session.json", content: JSON.stringify(sessionObj, null, 2) });
          await ghPutFilesAtomic(ws, filesToPush, `sync: ${sessionObj.fileName} (${filesToPush.length} files)`, env);

          const [patches, reqs] = await Promise.all([
            ghGetJsonFile(ws, "patches.json", env),
            ghGetJsonFile(ws, "requests.json", env),
          ]);
          return jsonResp({
            ok: true,
            workspace_repo: ws,
            synced_entries: syncedEntries,
            pending_patches_count: (patches?.data?.patches || []).length,
            read_requests: reqs?.data?.paths || [],
          });
        }

        if (request.method === "POST" && sub === "upload-entry") {
          const body = await request.json();
          const clean = safeEntryKey(body.path);
          if (!clean) return jsonResp({ error: "Missing path" }, 400);
          const files = [{ path: `files/${clean}`, content: String(body.content || "").slice(0, 200000), encoding: body.encoding || "utf8" }];
          const reqs = await ghGetJsonFile(ws, "requests.json", env);
          if (reqs?.data?.paths) {
            const next = reqs.data.paths.filter(p => safeEntryKey(p) !== clean);
            files.push({ path: "requests.json", content: JSON.stringify({ paths: next, updatedAt: new Date().toISOString() }, null, 2) });
          }
          const sess = await ghGetJsonFile(ws, "session.json", env);
          if (sess?.data) {
            const se = new Set(sess.data.syncedEntries || []);
            se.add(clean);
            sess.data.syncedEntries = [...se];
            sess.data.updatedAt = new Date().toISOString();
            files.push({ path: "session.json", content: JSON.stringify(sess.data, null, 2) });
          }
          await ghPutFilesAtomic(ws, files, `upload-entry: ${clean}`, env);
          return jsonResp({ ok: true, path: clean });
        }

        if (request.method === "GET" && sub === "patches") {
          const patches = await ghGetJsonFile(ws, "patches.json", env);
          return jsonResp({ ok: true, patches: patches?.data?.patches || [] });
        }

        if (request.method === "POST" && sub === "patches/ack") {
          const body = await request.json();
          const ids = new Set(body.ids || []);
          const patches = await ghGetJsonFile(ws, "patches.json", env);
          const remain = (patches?.data?.patches || []).filter(p => !ids.has(p.id));
          await ghPutFilesAtomic(
            ws,
            [{ path: "patches.json", content: JSON.stringify({ patches: remain, updatedAt: new Date().toISOString() }, null, 2) }],
            `ack ${ids.size} patch(es)`,
            env
          );
          return jsonResp({ ok: true, remaining: remain.length });
        }

        return jsonResp({ error: "Unknown session route" }, 404);
      } catch (err) {
        return jsonResp({ ok: false, error: err.message }, 500);
      }
    }

    // 2. MCP Streamable HTTP Route (/api/mcp/<code>)
    const prefix = "/api/mcp/";
    if (!url.pathname.startsWith(prefix)) {
      return jsonResp({ ok: true, service: "nexus-studio-mcp", version: "3.0.0", tools: TOOLS.length });
    }

    const token = url.pathname.slice(prefix.length).trim();
    if (token !== expected) return jsonResp({ error: "Invalid Connect Code" }, 401);

    if (request.method === "GET") {
      return jsonResp({ ok: true, protocol: "mcp", server: "nexus-studio-mcp", version: "3.0.0", tools: TOOLS.map(t => t.name) });
    }

    let body = {};
    try { body = await request.json(); } catch (_) { return jsonResp({ error: "Invalid JSON" }, 400); }
    const id = body.id ?? null;
    const method = body.method || "";
    const params = body.params || {};

    if (method === "notifications/initialized") return new Response(null, { status: 202, headers: CORS });
    if (method === "initialize") {
      return jsonResp({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "nexus-studio-mcp", version: "3.0.0" },
        },
      });
    }
    if (method === "tools/list") return jsonResp({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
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

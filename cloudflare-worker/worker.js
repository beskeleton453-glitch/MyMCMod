/**
 * Cloudflare Worker Permanent MCP Relay Template
 * Deploy this to Cloudflare Workers (free tier) to get a permanent HTTPS URL:
 *   https://nexus-mcp-relay.<your-subdomain>.workers.dev/api/mcp/<CONNECT_CODE>
 *
 * Set Worker Secrets:
 *   UPSTREAM_MCP_URL  = https://<your-tunnel-or-server>/mcp
 *   NEXUS_CONNECT_CODE = nx_... (matching your MCP Bridge Connect Code)
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const prefix = "/api/mcp/";
    if (!url.pathname.startsWith(prefix)) {
      return new Response(JSON.stringify({ ok: true, service: "nexus-mcp-relay" }), {
        headers: { "Content-Type": "application/json", ...cors },
      });
    }

    const token = url.pathname.slice(prefix.length).trim();
    if (!env.NEXUS_CONNECT_CODE || token !== env.NEXUS_CONNECT_CODE) {
      return new Response(JSON.stringify({ error: "Invalid Connect Code" }), {
        status: 401,
        headers: { "Content-Type": "application/json", ...cors },
      });
    }

    if (!env.UPSTREAM_MCP_URL) {
      return new Response(JSON.stringify({ error: "UPSTREAM_MCP_URL not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json", ...cors },
      });
    }

    const upstream = await fetch(env.UPSTREAM_MCP_URL, {
      method: request.method,
      headers: {
        "Content-Type": request.headers.get("Content-Type") || "application/json",
        "Authorization": `Bearer ${env.NEXUS_CONNECT_CODE}`,
      },
      body: request.method === "GET" ? undefined : await request.text(),
    });

    const respHeaders = new Headers(upstream.headers);
    Object.entries(cors).forEach(([k, v]) => respHeaders.set(k, v));
    return new Response(upstream.body, { status: upstream.status, headers: respHeaders });
  },
};

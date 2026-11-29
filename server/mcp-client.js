// Minimalni MCP klijent (Streamable HTTP) – dashboard preko njega poziva AnythingMCP (Gardex MCP)
// za dugme "Objavi odmah". Ključ (AMCP_API_KEY) je samo na serveru, nikad u pregledaču.
"use strict";

class McpClient {
  constructor({ url, apiKey, authHeader = "Authorization", authPrefix = "Bearer " }) {
    this.url = url; this.apiKey = apiKey; this.authHeader = authHeader; this.authPrefix = authPrefix;
    this.session = null; this.nextId = 1;
  }
  get configured() { return !!(this.url && this.apiKey); }

  async _post(body, withSession = true) {
    const headers = { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" };
    if (this.apiKey) headers[this.authHeader] = this.authPrefix + this.apiKey;
    if (withSession && this.session) headers["Mcp-Session-Id"] = this.session;
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 120000);
    try {
      const res = await fetch(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: ctrl.signal });
      const sid = res.headers.get("mcp-session-id"); if (sid) this.session = sid;
      const text = await res.text();
      if (!res.ok && res.status !== 202) { const e = new Error(`MCP server HTTP ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; throw e; }
      if (!text.trim()) return null;
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("text/event-stream")) {
        let last = null;
        for (const line of text.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          try { const m = JSON.parse(line.slice(5).trim()); if (m && (m.result !== undefined || m.error) && m.id === body.id) last = m; } catch (_) {}
        }
        return last;
      }
      return JSON.parse(text);
    } finally { clearTimeout(timer); }
  }

  async _init() {
    this.session = null;
    const r = await this._post({ jsonrpc: "2.0", id: this.nextId++, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "gardex-dashboard", version: "1.0" } } }, false);
    if (r && r.error) throw new Error("MCP initialize: " + (r.error.message || JSON.stringify(r.error)));
    await this._post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async callTool(name, args) {
    if (!this.configured) throw new Error("Gardex MCP nije podešen na serveru (AMCP_URL / AMCP_API_KEY u .env).");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!this.session) await this._init();
        const r = await this._post({ jsonrpc: "2.0", id: this.nextId++, method: "tools/call", params: { name, arguments: args || {} } });
        if (!r) throw new Error("Prazan odgovor MCP servera");
        if (r.error) throw new Error(r.error.message || JSON.stringify(r.error));
        return r.result;
      } catch (e) {
        if (attempt === 0 && (e.status === 404 || e.status === 400 || e.status === 401)) { this.session = null; continue; }
        throw e;
      }
    }
  }
}

module.exports = { McpClient };

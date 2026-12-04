// MCP server za agente (zakazane zadatke u Claude-u): isti alati kao baza artifakta
// (db_list, db_get, db_query, db_write) da bi uputstva agenata ostala skoro ista.
// Dodaje se u claude.ai kao custom konektor "Gardex baza" sa tajnim URL-om.
"use strict";
const { WP_TOOLS, wpCall } = require("./wp");

const TOOLS = [
  { name: "db_collections", description: "Lista kolekcija u Gardex bazi sa brojem dokumenata.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true } },
  { name: "db_list", description: "Lista dokumenata jedne kolekcije (npr. products, orders, leads, msgs, posts, kampanje, mxracuni, docs, settings). Vraća {docs:[{id, version, data}], total, nextOffset}. Za sledeću stranu pošalji offset = nextOffset.",
    inputSchema: { type: "object", required: ["collection"], properties: {
      collection: { type: "string" }, limit: { type: "integer", description: "1–1000, podrazumevano 300" },
      offset: { type: "integer" }, orderBy: { type: "string", description: "polje za sortiranje" }, desc: { type: "boolean" } } },
    annotations: { readOnlyHint: true } },
  { name: "db_get", description: "Jedan dokument po putanji \"kolekcija/id\" (npr. settings/sync). Vraća {exists, id, version, data}. version šalji kao ifVersion pri izmeni.",
    inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } },
    annotations: { readOnlyHint: true } },
  { name: "db_query", description: "Pretraga kolekcije po poljima. where: [{field, op (== != < <= > >=), value}]. Vraća isto kao db_list.",
    inputSchema: { type: "object", required: ["collection"], properties: {
      collection: { type: "string" },
      where: { type: "array", items: { type: "object", required: ["field", "value"], properties: { field: { type: "string" }, op: { type: "string" }, value: {} } } },
      orderBy: { type: "string" }, desc: { type: "boolean" }, limit: { type: "integer" }, offset: { type: "integer" } } },
    annotations: { readOnlyHint: true } },
  { name: "db_write", description: "Upis u bazu, sve operacije zajedno (ili sve ili nijedna). ops: [{op, path, data, ifVersion}]. op: \"set\" (zameni ceo dokument), \"merge\" (spoji polja, pravi dokument ako ne postoji), \"update\" (izmeni polja postojećeg dokumenta), \"add\" (novi dokument sa automatskim id-jem; path = ime kolekcije), \"delete\". ifVersion = verzija iz poslednjeg čitanja (obavezno kod izmene postojećeg dokumenta; konflikt znači da je neko u međuvremenu izmenio dokument – pročitaj ponovo). Najviše 200 operacija.",
    inputSchema: { type: "object", required: ["ops"], properties: { ops: { type: "array", items: { type: "object", required: ["op", "path"], properties: {
      op: { type: "string", enum: ["set", "merge", "update", "add", "delete"] }, path: { type: "string" }, data: { type: "object" }, ifVersion: { type: "integer" } } } } } },
    annotations: { readOnlyHint: false, destructiveHint: true } },
];

function text(obj, isError) {
  return { content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }], ...(isError ? { isError: true } : {}) };
}

function createAgentMcp(store) {
  function call(name, a = {}) {
    try {
      switch (name) {
        case "db_collections": return text(store.collections());
        case "db_list": {
          const r = store.list(a.collection, { limit: a.limit || 300, offset: a.offset, orderBy: a.orderBy, dir: a.desc ? "desc" : "asc" });
          return text(r);
        }
        case "db_query": {
          const r = store.list(a.collection, { where: a.where || [], limit: a.limit || 300, offset: a.offset, orderBy: a.orderBy, dir: a.desc ? "desc" : "asc" });
          return text(r);
        }
        case "db_get": {
          const [col, id] = store.constructor.split(a.path);
          const d = store.get(col, id);
          return text(d ? { exists: true, id: d.id, version: d.version, data: d.data } : { exists: false, id });
        }
        case "db_write": {
          const ops = (a.ops || []).map(o => (o.op === "add" ? { ...o, path: String(o.path || "").split("/")[0] } : o));
          return text({ ok: true, results: store.write(ops, "agent") });
        }
        default: return text("Nepoznat alat: " + name, true);
      }
    } catch (e) {
      return text({ error: e.code || "error", message: e.message }, true);
    }
  }

  async function callAsync(name, a) {
    if (String(name || "").startsWith("wp_")) {
      try { const r = await wpCall(name, a || {}); return r && r.__mcp ? { content: r.__mcp } : text(r); } catch (e) { return text({ error: "wordpress", message: e.message }, true); }
    }
    return call(name, a);
  }

  async function handle(msg) {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return { jsonrpc: "2.0", id: msg && msg.id !== undefined ? msg.id : null, error: { code: -32600, message: "Invalid Request" } };
    if (msg.id === undefined || msg.id === null) return null; // notifikacija
    const ok = result => ({ jsonrpc: "2.0", id: msg.id, result });
    switch (msg.method) {
      case "initialize": {
        const supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
        const v = msg.params && supported.includes(msg.params.protocolVersion) ? msg.params.protocolVersion : "2025-06-18";
        return ok({ protocolVersion: v, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "gardex-baza", version: "1.0.0" },
          instructions: "Gardex baza (dashboard na sopstvenom serveru). Putanje su kolekcija/id. Pre izmene postojećeg dokumenta pročitaj ga (db_get/db_list) i pošalji ifVersion. Alati wp_* menjaju sajt gardex.eu: koristi ih samo kad korisnik u razgovoru traži izmenu sajta (nikad iz zakazanih zadataka), pre izmene pročitaj sadržaj i opiši izmenu." });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: TOOLS.concat(WP_TOOLS) });
      case "tools/call": return ok(await callAsync(msg.params && msg.params.name, msg.params && msg.params.arguments));
      case "resources/list": return ok({ resources: [] });
      case "prompts/list": return ok({ prompts: [] });
      default: return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: " + msg.method } };
    }
  }

  return async function process(body) {
    if (Array.isArray(body)) { const out = (await Promise.all(body.map(handle))).filter(Boolean); return out.length ? out : null; }
    return handle(body);
  };
}

module.exports = { createAgentMcp, TOOLS };

// Direktan Claude (Anthropic API) za Gardex: brz odgovor umesto agenta.
// Ključ: ANTHROPIC_API_KEY u .env (nikad u kodu). Model: AI_MODEL ili najnoviji Sonnet sa naloga.
"use strict";
const KEY = process.env.ANTHROPIC_API_KEY || "";
const MODEL_ENV = process.env.AI_MODEL || "";
const DAILY = parseInt(process.env.AI_DAILY_LIMIT || "500", 10);
let models = { main: "", at: 0 };
const usage = new Map();

class AiErr extends Error { constructor(code, msg, status = 502) { super(msg); this.code = code; this.status = status; } }

async function model() {
  if (MODEL_ENV) return MODEL_ENV;
  if (models.main && Date.now() - models.at < 24 * 3600e3) return models.main;
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01" } });
    const ids = ((await r.json()).data || []).map(m => m.id);
    models = { main: ids.find(i => /sonnet/i.test(i)) || ids.find(i => /opus/i.test(i)) || ids[0] || "", at: Date.now() };
  } catch (_) {}
  return models.main;
}

function toMessages(input, json) {
  let msgs = typeof input === "string" ? [{ role: "user", content: input }]
    : Array.isArray(input) ? input.map(m => ({ role: m.role === "assistant" ? "assistant" : "user", content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }))
    : [{ role: "user", content: JSON.stringify(input) }];
  const out = [];
  for (const m of msgs) { if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += "\n\n" + m.content; else out.push({ ...m }); }
  while (out.length && out[0].role !== "user") out.shift();
  if (!out.length) throw new AiErr("invalid_argument", "Prazan zahtev", 400);
  if (json) { const last = out[out.length - 1]; if (last.role === "user") last.content += "\n\nOdgovori samo JSON-om, bez drugog teksta i bez ``` oznaka."; }
  return out;
}

async function ask(user, b) {
  if (!KEY) throw new AiErr("not_configured", "ANTHROPIC_API_KEY nije upisan na serveru.", 503);
  const day = new Date().toISOString().slice(0, 10), u = usage.get(user.id) || { day, n: 0 };
  if (u.day !== day) { u.day = day; u.n = 0; }
  if (u.n >= DAILY) throw new AiErr("rate_limited", `Dnevni limit od ${DAILY} AI zahteva je potrošen.`, 429);
  u.n++; usage.set(user.id, u);
  const json = b.format === "json", m = await model();
  if (!m) throw new AiErr("upstream_error", "Ne mogu da pročitam Claude modele – proveri ključ i kredit na console.anthropic.com.");
  let r, j;
  try {
    r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(240000),
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: m, max_tokens: 8000, messages: toMessages(b.input, json) }) });
    j = await r.json().catch(() => ({}));
  } catch (e) { throw new AiErr("upstream_error", "Claude nije odgovorio (" + (e.name === "TimeoutError" ? "isteklo vreme" : e.message) + ")"); }
  if (!r.ok) {
    const msg = (j.error && j.error.message) || "HTTP " + r.status;
    if (r.status === 401 || r.status === 403) throw new AiErr("not_configured", "Anthropic API ključ nije ispravan.", 503);
    if (r.status === 429 || r.status === 529) throw new AiErr("rate_limited", "Claude je zauzet, pokušaj za minut.", 429);
    if (r.status === 400 && /credit|balance/i.test(msg)) throw new AiErr("not_configured", "Nema kredita na Anthropic nalogu (console.anthropic.com → Billing).", 503);
    if (r.status === 404) models.at = 0;
    throw new AiErr("upstream_error", msg);
  }
  const text = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("").trim();
  if (!json) return { text };
  let s = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const i = s.search(/[{[]/), k = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (i >= 0 && k > i) s = s.slice(i, k + 1);
  try { return { json: JSON.parse(s) }; } catch (_) { const e = new AiErr("invalid_json", "Odgovor nije JSON", 502); e.text = text; throw e; }
}

module.exports = { configured: () => !!KEY, ask };

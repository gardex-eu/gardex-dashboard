// AI asistent preko agenta: dashboard upiše zahtev u kolekciju "ai", server odmah pokrene
// zakazani zadatak (Claude routine) preko API okidača, agent pročita zahtev i upiše odgovor.
// Tako AI radi preko claude.ai pretplate, bez posebnog API ključa.
"use strict";

const FIRE_URL = process.env.AGENT_FIRE_URL || "";     // https://api.anthropic.com/v1/claude_code/routines/<id>/fire
const FIRE_TOKEN = process.env.AGENT_FIRE_TOKEN || ""; // sk-ant-oat01-... (token tog zadatka)
const MIN_GAP_MS = 40 * 1000; // agent obrađuje sve zahteve koji čekaju, pa ne pokrećemo novi ako je jedan upravo krenuo

let lastFire = 0;
let pendingTimer = null;

function configured() { return !!(FIRE_URL && FIRE_TOKEN); }
// AI asistent je uvek uključen; bez API okidača agent se pokreće ručno (Run now na claude.ai)
function enabled() { return process.env.AGENT_AI !== "0"; }

async function fireNow(reason) {
  lastFire = Date.now();
  const r = await fetch(FIRE_URL, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + FIRE_TOKEN,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "experimental-cc-routine-2026-04-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: reason }),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    const e = new Error(`Pokretanje agenta nije uspelo (HTTP ${r.status}) ${t.slice(0, 200)}`);
    e.status = r.status;
    throw e;
  }
}

// Pokreni agenta; ako je upravo pokrenut, zakaži jedno pokretanje posle kratke pauze
// (za slučaj da je prethodni agent već završio pre nego što je ovaj zahtev stigao).
function fire(store, id) {
  if (!configured()) return Promise.resolve();
  const wait = lastFire + MIN_GAP_MS - Date.now();
  if (wait <= 0) {
    return fireNow("Novi zahtev za AI asistenta: ai/" + id).catch(e => markError(store, id, e.message));
  }
  if (!pendingTimer) {
    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      const still = store.list("ai", { where: [{ field: "status", op: "==", value: "ceka" }], limit: 1 });
      if (still.total > 0) fireNow("Zahtevi za AI asistenta čekaju (" + still.total + ")").catch(e => console.error(e.message));
    }, wait + 1000);
  }
  return Promise.resolve();
}

function markError(store, id, message) {
  try {
    const d = store.get("ai", id);
    if (d && d.data.status === "ceka") store.write([{ op: "update", path: "ai/" + id, data: { status: "greska", greska: message } }], "server");
  } catch (_) {}
  console.error("AI agent:", message);
}

// Brisanje starih zahteva (starijih od 7 dana)
function cleanup(store) {
  try {
    const old = new Date(Date.now() - 7 * 864e5).toISOString();
    const r = store.list("ai", { where: [{ field: "createdAt", op: "<", value: old }], limit: 500 });
    if (r.docs.length) store.write(r.docs.map(d => ({ op: "delete", path: "ai/" + d.id })), "server");
  } catch (_) {}
}

module.exports = { configured, enabled, fire, cleanup };

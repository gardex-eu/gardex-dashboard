// WhatsApp (Cloud API, Coexistence sa WhatsApp Business aplikacijom) ↔ Gardex dashboard.
// .env: WA_APP_ID, WA_APP_SECRET, WA_CONFIG_ID (Embedded Signup konfiguracija), WA_VERIFY_TOKEN (webhook)
// Posle povezivanja: token, waba_id i phone_number_id u DATA_DIR/whatsapp-secret.json (ne u bazi).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const G = "https://graph.facebook.com/v23.0/";

function createWhatsApp({ store, dataDir }) {
  const E = process.env;
  const file = path.join(dataDir, "whatsapp-secret.json");
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return {}; } };
  const write = o => fs.writeFileSync(file, JSON.stringify(o), { mode: 0o600 });
  const configured = () => !!(E.WA_APP_ID && E.WA_APP_SECRET && E.WA_CONFIG_ID);
  const connected = () => !!(read().token && read().phoneId);
  const nowIso = () => new Date().toISOString();

  async function graph(method, p, body, token) {
    const r = await fetch(G + p, { method, headers: { Authorization: "Bearer " + (token || read().token), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error("WhatsApp: " + (j.error?.error_user_msg || j.error?.message || "HTTP " + r.status));
    return j;
  }

  // Embedded Signup (Coexistence): kod iz FB.login + waba_id/phone_number_id iz poruke prozora
  async function finishSignup({ code, wabaId, phoneId, redirectUri }) {
    const q = new URLSearchParams({ client_id: E.WA_APP_ID, client_secret: E.WA_APP_SECRET, code, ...(redirectUri ? { redirect_uri: redirectUri } : {}) });
    const r = await fetch(G + "oauth/access_token?" + q);
    const j = await r.json();
    if (!j.access_token) throw new Error("Meta nije dala token: " + (j.error?.message || JSON.stringify(j).slice(0, 200)));
    const token = j.access_token;
    if (!wabaId || !phoneId) {
      // rezerva: nađi WABA i broj preko debug_token
      const dbg = await (await fetch(G + "debug_token?" + new URLSearchParams({ input_token: token, access_token: E.WA_APP_ID + "|" + E.WA_APP_SECRET }))).json();
      const gs = dbg.data?.granular_scopes || [];
      wabaId = wabaId || (gs.find(s => s.scope === "whatsapp_business_management")?.target_ids || [])[0];
      if (wabaId && !phoneId) phoneId = ((await graph("GET", wabaId + "/phone_numbers", null, token)).data || [])[0]?.id;
    }
    if (!wabaId || !phoneId) throw new Error("Nije pronađen WhatsApp nalog ili broj.");
    await graph("POST", wabaId + "/subscribed_apps", {}, token); // webhook za ovu aplikaciju
    let info = {};
    try { info = await graph("GET", phoneId + "?fields=display_phone_number,verified_name", null, token); } catch (_) {}
    write({ token, wabaId, phoneId, number: info.display_phone_number || "", name: info.verified_name || "", at: nowIso() });
    // Coexistence: sinhronizacija kontakata i istorije (ako vlasnik dozvoli u aplikaciji)
    for (const t of ["smb_app_state_sync", "history"]) { try { await graph("POST", phoneId + "/smb_app_data", { messaging_product: "whatsapp", sync_type: t }, token); } catch (_) {} }
    return { number: info.display_phone_number || "", name: info.verified_name || "" };
  }

  function verifySig(raw, sig) {
    if (!E.WA_APP_SECRET) return false;
    const h = "sha256=" + crypto.createHmac("sha256", E.WA_APP_SECRET).update(raw).digest("hex");
    try { return sig && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(String(sig))); } catch (_) { return false; }
  }

  // poruke sa webhooka → msgs (+ lead)
  function onWebhook(body) {
    const ops = [];
    for (const en of body.entry || []) for (const ch of en.changes || []) {
      const v = ch.value || {};
      const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name || ""]));
      if (ch.field === "messages") {
        for (const m of v.messages || []) {
          const from = m.from, txt = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || (m.type === "image" ? "[slika] " + (m.image?.caption || "") : m.type === "document" ? "[dokument] " + (m.document?.filename || "") : m.type === "audio" ? "[glasovna poruka]" : m.type === "location" ? "[lokacija]" : "[" + m.type + "]");
          const at = m.timestamp ? new Date(+m.timestamp * 1000).toISOString() : nowIso();
          const ime = names[from] || "+" + from, id = "wa_" + m.id.replace(/[^\w-]/g, "").slice(-40);
          if (store.get("msgs", id)) continue;
          ops.push({ op: "set", path: "msgs/" + id, data: { at, platforma: "whatsapp", kupac: ime, kontakt: "WhatsApp +" + from, waId: from, poruka: txt.trim(), status: "novo", izvor: "whatsapp", extId: m.id, leadId: "wa_" + from } });
          const lid = "wa_" + from, lead = store.get("leads", lid);
          if (!lead) ops.push({ op: "set", path: "leads/" + lid, data: { createdAt: at, ime, izvor: "WhatsApp", kontakt: "WhatsApp +" + from, telefon: "+" + from, poruka: txt.trim(), proizvod: "", status: "novo" } });
          else ops.push({ op: "merge", path: "leads/" + lid, data: { poruka: (String(lead.data.poruka || "") + "\n" + txt.trim()).slice(-2000), status: lead.data.status === "zatvoreno" ? "novo" : lead.data.status, izmenjeno: nowIso() } });
        }
        for (const st of v.statuses || []) {
          const q = store.list("msgs", { limit: 1, where: [{ field: "waMsgId", op: "==", value: st.id }] }).docs[0];
          if (q) ops.push({ op: "merge", path: "msgs/" + q.id, data: { waStatus: st.status, ...(st.status === "failed" ? { status: "greska", greska: "WhatsApp: " + (st.errors?.[0]?.title || "nije isporučeno") } : {}) } });
        }
      }
      if (ch.field === "smb_message_echoes") {
        // odgovor poslat iz aplikacije na telefonu → zabeleži kao odgovoreno
        for (const m of v.message_echoes || []) {
          const to = m.to, q = store.list("msgs", { limit: 5, where: [{ field: "waId", op: "==", value: to }, { field: "status", op: "==", value: "novo" }] }).docs;
          for (const d of q) ops.push({ op: "merge", path: "msgs/" + d.id, data: { status: "odgovoreno", odgovor: m.text?.body || "(iz aplikacije)", odgovorenoAt: nowIso(), izTelefona: true } });
        }
      }
    }
    if (ops.length) store.write(ops, "whatsapp");
    return ops.length;
  }

  async function sendText(to, text) {
    const s = read();
    const j = await graph("POST", s.phoneId + "/messages", { messaging_product: "whatsapp", recipient_type: "individual", to: String(to).replace(/\D/g, ""), type: "text", text: { preview_url: true, body: String(text).slice(0, 4096) } });
    return j.messages?.[0]?.id || "";
  }

  // šabloni (message templates) našeg WABA i slanje šablona (whatsapp_business_management + messaging)
  async function templates() {
    const s = read(); if (!s.wabaId) return [];
    const j = await graph("GET", s.wabaId + "/message_templates?fields=name,language,status,category,components&limit=50");
    return (j.data || []).map(t => ({ name: t.name, language: t.language, status: t.status, category: t.category, body: (t.components || []).find(c => c.type === "BODY")?.text || "", header: (t.components || []).find(c => c.type === "HEADER")?.text || "" }));
  }
  async function sendTemplate(to, name, language, params) {
    const s = read();
    const comps = (params || []).length ? [{ type: "body", parameters: params.map(v => ({ type: "text", text: String(v).slice(0, 1000) })) }] : [];
    const j = await graph("POST", s.phoneId + "/messages", { messaging_product: "whatsapp", to: String(to).replace(/\D/g, ""), type: "template", template: { name, language: { code: language || "en" }, ...(comps.length ? { components: comps } : {}) } });
    return j.messages?.[0]?.id || "";
  }
  // provera da token još važi (test token traje 24 h)
  async function check() {
    const s = read(); if (!s.token || !s.phoneId) return { ok: false, error: "not connected" };
    try { const i = await graph("GET", s.phoneId + "?fields=display_phone_number,verified_name,quality_rating"); return { ok: true, number: i.display_phone_number || s.number, name: i.verified_name || s.name, quality: i.quality_rating || "" }; }
    catch (e) { return { ok: false, error: e.message.replace(/^WhatsApp: /, "") }; }
  }

  // odobreni odgovori (status "odobreno") se šalju odmah
  let busy = false;
  async function flush() {
    if (busy || !connected()) return; busy = true;
    try {
      const list = store.list("msgs", { limit: 50, where: [{ field: "platforma", op: "==", value: "whatsapp" }, { field: "status", op: "==", value: "odobreno" }] }).docs;
      for (const d of list) {
        const m = d.data;
        try {
          const id = await sendText(m.waId, m.odgovor || "");
          store.write([{ op: "merge", path: "msgs/" + d.id, data: { status: "poslato", poslatoAt: nowIso(), waMsgId: id, greska: "" } }], "whatsapp");
        } catch (e) {
          const msg = /24|re-engagement|131047/i.test(e.message) ? "Prošlo je više od 24 h od poruke kupca – WhatsApp dozvoljava samo odobreni šablon. Odgovorite iz aplikacije na telefonu." : e.message;
          store.write([{ op: "merge", path: "msgs/" + d.id, data: { status: "greska", greska: msg } }], "whatsapp");
        }
      }
    } finally { busy = false; }
  }

  return { configured, connected, status: () => { const s = read(); return { configured: configured(), connected: connected(), number: s.number || "", name: s.name || "", wabaId: s.wabaId || "", phoneId: s.phoneId || "", appId: E.WA_APP_ID || "", configId: E.WA_CONFIG_ID || "" }; }, finishSignup, verifySig, onWebhook, flush, sendText, templates, sendTemplate, check, disconnect: () => { try { fs.unlinkSync(file); } catch (_) {} } };
}

module.exports = { createWhatsApp };

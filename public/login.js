(function () {
  "use strict";
  const m = document.getElementById("m");
  if (new URLSearchParams(location.search).get("pw")) { m.className = "msg ok"; m.textContent = "Lozinka je promenjena. Prijavi se novom lozinkom."; }
  document.getElementById("f").addEventListener("submit", async ev => {
    ev.preventDefault();
    const b = document.getElementById("b"); b.disabled = true; m.className = "msg"; m.textContent = "";
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Gardex": "1" },
        body: JSON.stringify({ email: document.getElementById("e").value, password: document.getElementById("p").value }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { location.href = "/"; return; }
      m.textContent = j.message || "Prijava nije uspela";
    } catch (_) { m.textContent = "Server nije dostupan"; }
    b.disabled = false;
  });
})();

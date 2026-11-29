# Gardex kontrolni centar (sopstveni server)

Dashboard firme Gardex (RENE GROUP d.o.o.): Pregled, Prodaja, Lager, Leadovi i Inbox, Računi, Pozivi, Oglasi, Reklame, Podešavanja.
Radi na našem serveru (Contabo VPS 77.216.144.204), pored AnythingMCP-a.

- **Adresa:** https://app.77-216-144-204.sslip.io (kasnije `app.gardex.eu`)
- **Kod:** ovaj GitHub repo. Svaka izmena na grani `main` se sama postavlja na server (GitHub Actions, oko 1–2 minuta).
- **Podaci:** baza na serveru (`/opt/gardex-dashboard/data/gardex.db`), nikad na GitHub-u. Rezervna kopija se pravi svaki dan (`data/backups`, čuva se 14 dana).

## Kako radimo izmene

1. Vlasnik napiše Claude-u šta treba promeniti.
2. Claude izmeni kod u ovom repou i pošalje izmenu na `main`.
3. GitHub Actions proveri kod, prenese ga na server i pokrene novu verziju.
4. U kartici **Actions** na GitHub-u vidi se da li je prošlo (zeleno) ili nije (crveno, sa razlogom). Ako nešto ne valja, vraća se prethodna verzija: GitHub → Commits → izmena → **Revert**.

## Delovi

| Fajl | Šta je |
|---|---|
| `public/index.html` | ceo dashboard (isti kao na claude.ai) |
| `public/shim.js` | veza dashboarda sa našim serverom (baza uživo, objave, preuzimanje fajlova, meni korisnika) |
| `public/login.html`, `public/admin.html` | prijava; korisnici i dozvole (samo CEO) |
| `server/server.js` | server: prijava, baza, uživo osvežavanje, "Objavi odmah", sličice sa Drive-a |
| `server/store.js` | baza (SQLite): kolekcija/dokument sa verzijama, isto kao baza artifakta |
| `server/auth.js` | korisnici, uloge, dozvole, sesije |
| `server/agent-mcp.js` | MCP za agente (`db_list`, `db_get`, `db_query`, `db_write`) |
| `server/cli.js` | komande na serveru (korisnici, uvoz, backup) |
| `deploy/install.sh` | jednokratna instalacija na serveru |
| `.github/workflows/deploy.yml` | automatski deploy |

Bez spoljnih paketa – samo Node 22 (ugrađeni SQLite).

## Korisnici i dozvole

- Uloge: **CEO** (sve + upravljanje korisnicima), **Manager** (sve vidi i menja), **Samo pregled**. Dozvole se menjaju u dashboardu: meni dole levo → **Korisnici i dozvole** (za svaki deo baze: izmena / pregled / nema). Može se dodati i nova uloga.
- Novi korisnik dobija privremenu lozinku koja se prikaže samo jednom; posle prijave je menja (meni → Promeni lozinku).
- Svaka izmena se beleži (ko, kada, šta) – Korisnici i dozvole → Istorija izmena.

## Jednokratno podešavanje

### 1. Na serveru (PowerShell → `ssh root@77.216.144.204`)

```bash
apt-get install -y rsync
mkdir -p /opt/gardex-dashboard
ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N "" -C github-deploy
cat ~/.ssh/github_deploy.pub >> ~/.ssh/authorized_keys
base64 -w0 ~/.ssh/github_deploy; echo
```

Poslednja komanda ispiše privatni ključ u jednom dugom redu. Kopiraj ga **samo u GitHub** (korak 2), nikome ga ne šalji i ne lepi ga u čet.

### 2. Na GitHub-u: repo → Settings → Secrets and variables → Actions → New repository secret

| Ime | Vrednost |
|---|---|
| `SERVER_HOST` | `77.216.144.204` |
| `SERVER_SSH_KEY` | privatni ključ iz koraka 1 (ceo, sa BEGIN/END redovima) |

### 3. Prvi deploy

GitHub → **Actions** → **Deploy na server** → **Run workflow**. Prenese fajlove u `/opt/gardex-dashboard` i javi da treba pokrenuti instalaciju.

### 4. Instalacija na serveru

```bash
bash /opt/gardex-dashboard/deploy/install.sh
```

Skripta sama pronađe AnythingMCP mrežu i Caddy, doda HTTPS adresu dashboarda, pokrene ga i napravi tvoj CEO nalog (pita email i ime, ispiše privremenu lozinku). Na kraju ispiše **adresu MCP-a za agente** – nju dodaj u claude.ai kao custom konektor **Gardex baza**.

API ključ za dugme „Objavi odmah“: AnythingMCP → **MCP Servers → Default → API keys → Generate** (ključ počinje sa `mcp_`). Upisuje se u `/opt/gardex-dashboard/.env` kao `AMCP_API_KEY=`, uz `AMCP_URL=https://77-216-144-204.sslip.io/mcp/cmx0zwrl5000520ocxb8xo8i5` i `AMCP_AUTH_HEADER=X-API-Key` (prazan `AMCP_AUTH_PREFIX`), pa `cd /opt/gardex-dashboard && docker compose up -d`.

### 5. Menadžeri

U dashboardu: meni dole levo → Korisnici i dozvole → Dodaj korisnika (uloga Manager).

## Komande na serveru

```bash
cd /opt/gardex-dashboard
docker compose ps                                   # da li radi
docker compose logs --tail 100 app                  # logovi
docker compose exec app node server/cli.js users    # lista korisnika
docker compose exec app node server/cli.js reset-password email@firma.si
docker compose exec app node server/cli.js add-user email@firma.si "Ime Prezime" manager
docker compose exec app node server/cli.js backup   # rezervna kopija odmah
docker compose exec app node server/cli.js import /data/import.json   # uvoz podataka
```

**Vraćanje iz rezervne kopije:** `docker compose stop app && cp data/backups/gardex-GGGG-MM-DD.db data/gardex.db && rm -f data/gardex.db-wal data/gardex.db-shm && docker compose start app`.

**Posle ažuriranja AnythingMCP-a** (ako `git pull` vrati njihov Caddyfile): ponovo `bash /opt/gardex-dashboard/deploy/install.sh` (ne dira postojeće podatke ni korisnike).

## AI asistent (preko agenta)

Asistent na svakoj kartici, „Napiši ponovo“ i „AI piše oglase“ ne zovu AI direktno: dashboard upiše zahtev u kolekciju `ai`, server odmah pokrene zakazani zadatak **Gardex asistent** preko njegovog API okidača, agent upiše odgovor (obično 1–2 minuta), a izmene se primenjuju tek na klik **Primeni**. Radi preko claude.ai pretplate, bez posebnog API ključa.

Bez API okidača (trenutno stanje naloga): posle slanja pitanja klikni **Run now** kod zadatka „Gardex asistent“ na claude.ai (Scheduled tasks); dashboard čeka odgovor do 30 minuta. Kad API okidač postane dostupan: zadatak → Add another trigger → API → Generate token, pa URL i token u `.env` kao `AGENT_FIRE_URL=` i `AGENT_FIRE_TOKEN=` i `docker compose up -d` – tada se agent pokreće sam. Stari zahtevi (>7 dana) se brišu automatski.

## MCP za agente

Zakazani zadaci u Claude-u koriste konektor **Gardex baza** (adresa iz install.sh). Alati:

- `db_collections` – kolekcije i broj dokumenata
- `db_list {collection, limit, offset, orderBy, desc}`
- `db_get {path: "kolekcija/id"}` → `{exists, version, data}`
- `db_query {collection, where:[{field, op, value}], orderBy, desc, limit}`
- `db_write {ops:[{op: set|merge|update|add|delete, path, data, ifVersion}]}` – sve ili ništa; `ifVersion` iz poslednjeg čitanja

Kolekcije: products, orders, leads, calls, docs, ads, moves, reports, todos, recs, listings, msgs, mxracuni, posts, kampanje, settings (firma, sync, inbox, marketing, oglasi).

Sličice objava (`thumbs/<DriveFileId>.jpg`) server sam preuzima sa Drive-a (folder Objave je javan) – agenti više ne moraju da ih prave.

## PLANET GLOBAL dashboard (isti server, isti kod)

Drugi dashboard radi iz istog repoa kao poseban kontejner (`planetglobal-dashboard`) sa svojom bazom (`data-pg/planetglobal.db`) i adresom **https://pg.77-216-144-204.sslip.io**.

| Fajl | Šta je |
|---|---|
| `apps/planetglobal/public/index.html` | PLANET GLOBAL dashboard (isti kao na claude.ai) |
| `apps/planetglobal/public/shim.js` | veza sa serverom: baza, prijava, Claude, Gmail, Drive, Minimax |
| `server/pg.js` | Claude (Anthropic API), Gmail i Google Drive (jedan Google nalog firme), Minimax preko AnythingMCP |
| `server/app-config.js` | koja aplikacija radi u kontejneru (`APP=planetglobal`), uloge i nazivi |
| `docker-compose.pg.yml`, `deploy/install-pg.sh` | pokretanje i jednokratna instalacija |

**Uloge:** Vlasnik (sve + korisnici), Dispečer (sve vidi i menja), Samo pregled, **Vozač** (fiksno: vidi samo ture svog vozila bez cena i klijenata, šalje CMR i sipanje kamerom direktno u dashboard).

**Instalacija (jednom):**

1. Na serveru: `bash /opt/gardex-dashboard/deploy/install-pg.sh` (napravi `.env.pg`, doda HTTPS adresu, pokrene, napravi vlasnika). Podaci sa claude.ai: pre toga stavi `planetglobal-export.json` u `/opt/gardex-dashboard/data-pg/import.json`.
2. U `/opt/gardex-dashboard/.env.pg` upiši ključeve, pa `docker compose -f docker-compose.pg.yml --env-file .env.pg up -d`:
   - `ANTHROPIC_API_KEY` – console.anthropic.com → API Keys (čitanje naloga, CMR, računa za gorivo, procena km). Bez njega se nalozi unose ručno.
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` – Google Cloud → APIs & Services: uključi Gmail API i Google Drive API, OAuth consent screen (External, dodaj svoj nalog kao test user ili Publish), Credentials → OAuth client ID → Web application, redirect URI `https://pg.77-216-144-204.sslip.io/oauth/google`. Zatim u dashboardu: Korisnici i dozvole → **Poveži Google nalog** (nalog firme, npr. planetglobal.dispo@gmail.com).
   - `PG_AMCP_URL`, `PG_AMCP_API_KEY` – AnythingMCP server sa konektorom Minimax PLANET GLOBAL (alati `mx_find_customer`, `mx_create_customer`, `mx_create_invoice`, `mx_issue_invoice_pdf`).
3. Posle toga svaka izmena na `main` sama osvežava oba dashboarda.

Komande: isto kao gore, samo `docker compose -f docker-compose.pg.yml --env-file .env.pg exec pg node server/cli.js ...`.

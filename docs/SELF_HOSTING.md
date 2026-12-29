# RMS on our own server (branch `Own_Server`)

This guide covers running RMS on the company's own Windows PC instead of Supabase Cloud + Render.
Since 2026-12-28 `main` and `Own_Server` are the same: this own-server setup is the live one
(the Render / Supabase Cloud files remain for reference only).

- **What runs:** self-hosted Supabase (database, login, file storage, live updates), the RMS API, the
  background worker and the web app, all in Docker on one PC.
- **How users reach it:** a Cloudflare Tunnel. The PC connects *out* to Cloudflare, so no port is
  opened on the office router and the office IP address stays hidden.
- **Addresses** (sub-domains can be changed in `init`):

| Address | What | Who uses it |
|---|---|---|
| `https://rms.<domain>` | the web app | everyone |
| `https://api.<domain>` | the RMS API | the web app |
| `https://sb.<domain>` | login, file uploads, live updates (Supabase, filtered: see below) | the web app |

Nothing else is reachable from the internet. The Supabase admin console (Studio) and the database
answer only on the server PC itself.

---

## 1. The server PC

**Minimum:** Windows 10/11 64-bit, 16 GB RAM, SSD with 100 GB free, wired internet.

1. **Windows settings**
   - Power: *Sleep = Never*, *Turn off the disk = Never*; in the BIOS, *Restore on AC power loss = On*.
   - Windows Update: set *Active hours* to the working day, so a restart happens only at night.
   - A **UPS** is strongly recommended: a power cut stops RMS for everyone.
2. **WSL 2 and Docker Desktop**
   - In an administrator PowerShell: `wsl --install`, then restart.
   - Install Docker Desktop (WSL 2 engine). In *Settings → General*, tick **Start Docker Desktop when
     you sign in**.
   - Give Docker 8 GB of memory. With the WSL 2 engine this is set in `C:\Users\<user>\.wslconfig`
     (create the file), then run `wsl --shutdown` and restart Docker Desktop:
     ```ini
     [wsl2]
     memory=8GB
     ```
     Without it WSL takes about a quarter of the RAM. 16 GB then gives only ~4 GB, and the Supabase
     services slow down or time out.
   - Docker Desktop starts only after a Windows sign-in. For unattended restarts, enable automatic
     sign-in for the account that runs RMS (`netplwiz`), and lock the screen with a policy if the PC is
     in a shared room.
3. **Tools:** Git for Windows and the Supabase CLI (`scoop install supabase`, or the Windows release
   from https://github.com/supabase/cli/releases). The CLI applies the database migrations.
4. **The code:**
   ```powershell
   git clone https://github.com/Hicksindia123/rms.git C:\RMS
   cd C:\RMS
   git checkout Own_Server
   ```

## 2. Domain: move the DNS from Bluehost to Cloudflare (once)

The domain stays registered at Bluehost; only its DNS moves to Cloudflare (free plan).

1. In Bluehost, write down (or screenshot) every DNS record of the domain: *Domains → (domain) →
   DNS*. Check **DNSSEC** there: if it is on, turn it off first (it would break the domain while the
   nameservers change).
2. Create a free Cloudflare account → **Add a domain** → enter the domain → plan **Free**.
3. Cloudflare imports the existing DNS records. **Compare them with the Bluehost list**: the website
   (`@`, `www`), the e-mail (`MX`, `mail`, `webmail`, the `TXT` records for SPF / DKIM / DMARC) and
   anything else. Add any record that is missing. Set every imported record to **DNS only** (grey
   cloud), so the website and e-mail keep working exactly as before.
4. Cloudflare shows two **nameservers**. In Bluehost: *Domains → (domain) → DNS / Nameservers →
   Change → Use custom nameservers*, enter the two Cloudflare nameservers and save.
5. Wait until Cloudflare says the domain is **Active** (minutes to 24 hours). Check that the company
   website opens and that e-mail still arrives.

A Cloudflare Tunnel needs the domain's DNS at Cloudflare: a single sub-domain cannot be handed over
on the free plan. The domain itself (registration, renewal, website hosting, mailboxes) stays at
Bluehost.

## 3. First installation

All commands run in PowerShell from the repository folder (e.g. `C:\RMS`).

```powershell
.\deploy\own-server\rms.ps1 init -Domain <your-domain>      # writes deploy\own-server\.env
```

`init` generates every secret (database password, login signing key, API keys, dashboard password)
into `deploy\own-server\.env`. That file is **never committed**. **Store a copy in the company
password manager**: without it, existing logins and backups cannot be used.

Open `deploy\own-server\.env` and fill in:
- `SUPER_ADMIN_EMAIL` (and `SUPER_ADMIN_NAME`): the first administrator. Leave
  `SUPER_ADMIN_PASSWORD` empty to be asked for it.

```powershell
.\deploy\own-server\rms.ps1 up        # first start downloads ~2 GB
.\deploy\own-server\rms.ps1 install   # empty database -> RMS (migrations, masters, catalogue, admin)
.\deploy\own-server\rms.ps1 status
```

`install` loads the reference data, the party and item masters, and the business catalogue
(DEC-87 / DEC-89 / DEC-92). It never loads demo data. It refuses to run on a database that already
has RMS in it. Then sign in as the Super Admin and create the other users in **Administration →
Users**.

## 4. Cloudflare Tunnel

1. Cloudflare dashboard → **Zero Trust → Networks → Tunnels → Create a tunnel** → *Cloudflared* →
   name `rms`. Choose **Docker** as the environment and copy the **token** (the long value after
   `--token`).
2. Put it in `deploy\own-server\.env`: `CLOUDFLARE_TUNNEL_TOKEN=<token>`, then
   `.\deploy\own-server\rms.ps1 up` (starts the `rms-cloudflared` container).
3. In the tunnel, add three **Public hostnames**:

| Subdomain | Domain | Type | URL |
|---|---|---|---|
| `rms` | your domain | HTTP | `rms-web:8080` |
| `api` | your domain | HTTP | `rms-api:8000` |
| `sb` | your domain | HTTP | `rms-sb-gateway:8080` |

   Use these container names exactly. Never point a hostname at `kong`, `studio` or `db`.
4. From a phone on mobile data, open `https://rms.<domain>`, sign in, and upload a carton video.

**`sb.<domain>` filter:** the gateway (`deploy/own-server/gateway/sb-gateway.conf`) lets through
only `/auth/v1`, `/storage/v1` and `/realtime/v1`. It refuses the Auth admin API, Studio, the REST
API and everything else.

## 4b. One fixed address on the domain (recommended): `https://rms.<domain>`

The same single-address layout as quick mode (§4a: `rms-edge` serves the web app at `/`, the API at
`/api` and only `/auth/v1`, `/storage/v1` and `/realtime/v1` of Supabase), but on a **permanent**
address through a named Cloudflare Tunnel. Only **one** public hostname is needed, and the web app
image is the same as in quick mode.

**Cloudflare (after §2):**
1. **Zero Trust → Networks → Tunnels → Create a tunnel** → *Cloudflared* → name `rms` → environment
   **Docker** → copy the **token** (the long value after `--token`). Do not run the command shown.
2. In the tunnel, **Public hostnames → Add**: subdomain `rms`, domain *your domain*, type **HTTP**,
   URL **`rms-edge:8080`**. Save. (Cloudflare creates the `rms` DNS record itself.)

**Server, moving the running quick-mode install (data, users and secrets are kept):**
```powershell
.\deploy\own-server\rms.ps1 backup
.\deploy\own-server\rms.ps1 domain -Domain <your-domain> -TunnelToken <token>
.\deploy\own-server\rms.ps1 status        # Public: https://rms.<your-domain>
```
`domain` saves the old file as `.env.before-domain-<time>`, rewrites only the address lines of
`.env` (mode `edge`) plus the tunnel token, stops the Quick Tunnel and restarts the stack. Users sign
in once more on the new address. Product-registration QR codes printed from now on carry the new
address (in quick mode they fell back to `http://localhost:18090` unless the system setting
`qr_public_base_url` was set).

**New server:** `rms.ps1 init -Domain <your-domain> -OneAddress`, put the token in `.env`
(`CLOUDFLARE_TUNNEL_TOKEN`), then `up` / `install` as in §3.

Another sub-domain: add `-Web <name>` to `domain` / `init` and use the same name in the Cloudflare
public hostname.

## 4a. No domain yet: quick mode (Cloudflare Quick Tunnel)

Until the domain is moved to Cloudflare, RMS can run with **one address** given by a free Cloudflare
*Quick Tunnel*. It needs no domain and no Cloudflare account.

```powershell
.\deploy\own-server\rms.ps1 init -Quick      # instead of -Domain
# put SUPER_ADMIN_EMAIL in deploy\own-server\.env
.\deploy\own-server\rms.ps1 up
.\deploy\own-server\rms.ps1 install
.\deploy\own-server\rms.ps1 url             # prints https://<words>.trycloudflare.com
```

- **One address:** a small edge server (`rms-edge`, `gateway/edge.conf`) serves the web app at `/`,
  the API at `/api`, and only `/auth/v1`, `/storage/v1` and `/realtime/v1` of Supabase. The REST /
  GraphQL APIs, Edge Functions, Studio and the Auth admin API are refused (404). On the server PC
  itself the same app is at http://localhost:18090.
- **The address changes** whenever the tunnel restarts (PC restart, Docker restart, `rms.ps1 up` after
  `down`). Run `rms.ps1 url` and send the new link. The app needs no rebuild: it is built with
  `same-origin` addresses and storage links are path-only (`STORAGE_LINKS_RELATIVE`).
- **Limits:** Cloudflare offers Quick Tunnels for testing, without an uptime guarantee; 100 MB per
  upload. Users stay signed in only on the same address: after an address change they sign in again.
- **Moving to the domain later:** `rms.ps1 domain` (§4b). The data stays.

## 5. Daily operation

| Task | Command |
|---|---|
| Is everything running? | `rms.ps1 status` |
| Logs of one service | `rms.ps1 logs -Service rms-api` (also `rms-web`, `rms-worker`, `auth`, `storage`, `db`, `cloudflared`) |
| Stop / start | `rms.ps1 down` / `rms.ps1 up` (data is kept) |
| New RMS version | `git pull`, then `rms.ps1 update` (rebuilds, applies new migrations, restarts) |
| Supabase admin console | http://localhost:18000 on the server PC (user `DASHBOARD_USERNAME`, password `DASHBOARD_PASSWORD` from `.env`) |

All containers restart by themselves after a crash or a Windows restart, once Docker Desktop is
running.

**Uptime alert:** a free monitor (e.g. UptimeRobot) checking `https://api.<domain>/health` every
5 minutes e-mails you when RMS is unreachable (power, internet, Docker stopped).

## 6. Backups

```powershell
.\deploy\own-server\rms.ps1 backup                       # -> backups\own-server\<date-time>\
.\deploy\own-server\rms.ps1 backup -BackupRoot D:\RMS-Backups
```

A backup folder holds:

| File | What |
|---|---|
| `rms_db_data.tar.gz`, `db-config.tar.gz` | snapshot of the whole database (RMS data, logins, file index) and its configuration |
| `rms_storage.tar.gz` | every uploaded video, photo and PDF |
| `rms-data.dump` | extra logical copy (`pg_dump`) of the RMS, login and storage tables, for inspection |
| `env.backup` | the secrets (keep the folder private) |

The snapshot is taken *cold*: the database and file storage stop for about a minute (tested: 110 s
in total, RMS unavailable for about a minute), which is why the schedule below runs at night.
Backups older than 14 days are deleted (`-KeepDays`).

At the end the script restarts the Supabase gateway and tests the sign-in (as `up`, `update` and
`restore` do). If it ends with `USERS CANNOT SIGN IN`, the backup itself is complete, but the login needs
attention: `rms.ps1 logs -Service kong`.

**Schedule it nightly** (Task Scheduler, as the user that runs Docker):

```powershell
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -File C:\RMS\deploy\own-server\rms.ps1 backup -BackupRoot D:\RMS-Backups'
$trigger = New-ScheduledTaskTrigger -Daily -At 2:30am
Register-ScheduledTask -TaskName 'RMS nightly backup' -Action $action -Trigger $trigger
```

Also copy the backup folder off the PC (a second disk, or a OneDrive / Google Drive folder). A
backup on the same disk does not survive a disk failure.

**Restore** (replaces ALL data; asks you to type `RESTORE`; about a minute). It refuses to start
if `.env` does not match the backup's `env.backup`, because the database snapshot carries its own
passwords and login key:

```powershell
.\deploy\own-server\rms.ps1 restore -From D:\RMS-Backups\20261220-023000
```

To restore on a new PC: install as in §1, copy `env.backup` to `deploy\own-server\.env`, run
`rms.ps1 up`, then `rms.ps1 restore -From <folder>`.

## 7. Removing the dry run before going live

The first test on this PC ran with `-Local` (localhost addresses, a test administrator and test
users). Before `init -Domain ...` for real, remove it completely:

```powershell
.\deploy\own-server\rms.ps1 down
docker volume rm rms-prod_rms_db_data rms-prod_db-config rms-prod_rms_storage
Remove-Item .\deploy\own-server\.env
```

## 8. Testing a stack

`frontend/tests/e2e/own_server_smoke.spec.ts` checks a running stack. It covers sign-in through the
real form, the live-update connection, a signed upload, and a 13 MB resumable upload through the
gateway, at 360 and 1280 px. It needs the e2e test users on that stack, so run it on a dry run, never
on production:

```powershell
cd frontend
$env:RMS_E2E_PORT='18080'; $env:RMS_E2E_API='http://localhost:18081'
$env:RMS_E2E_ENV_FILE='<file with VITE_SUPABASE_URL=http://localhost:18082 and VITE_SUPABASE_ANON_KEY=<ANON_KEY>>'
pnpm exec playwright test tests/e2e/own_server_smoke.spec.ts --project=desktop-chrome --workers=1
```

## 9. Moving to another PC later

1. On the old PC: `rms.ps1 backup`, then `rms.ps1 down`.
2. On the new PC: §1, then copy the backup folder and the `.env`, then `rms.ps1 up` and
   `rms.ps1 restore -From <folder>`.
3. In Cloudflare nothing changes: the same tunnel token now runs on the new PC (stop the old one
   first).

## 10. Limits and notes

- **Uploads:** at most **100 MB per request** (Cloudflare free plan). Videos above 6 MB use resumable
  uploads in 6 MB pieces, so longer carton videos are fine.
- **E-mail:** RMS sends none by default. Users get their passwords from the administrator.
- **Settings that only this branch uses** (`compose.own-server.yml`): `SUPABASE_JWT_HS256` (accept
  the self-hosted login tokens), `DATABASE_PRIVATE_NETWORK` (no TLS to the database on the same
  PC), `SUPABASE_PUBLIC_URL` (browser links to storage). They are off on `main`.
- **Supabase version:** pinned in `deploy/own-server/supabase/VENDORED.md`. Update it on purpose,
  after testing, never automatically.

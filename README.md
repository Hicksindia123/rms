# RMS – Replacement Management System

FastAPI (Python 3.12) + React 18 / TypeScript + Supabase (Postgres, Auth, Storage, Realtime).
Requirements: `RMS_DEVELOPMENT_MASTER_PLAN.md` · decisions: `docs/DECISIONS.md` · progress:
`docs/PROGRESS.md` · standing rules for contributors: `CLAUDE.md`.

## Run it live on this machine (own server, Docker)

Everything runs in Docker on one Windows PC and is published through a Cloudflare Tunnel
(details: `docs/SELF_HOSTING.md`).

```powershell
# start (also starts Docker Desktop if needed and opens the RMS address)
deploy\own-server\Start-RMS.cmd
# or step by step
.\deploy\own-server\rms.ps1 up          # start every container
.\deploy\own-server\rms.ps1 status      # health of every service
.\deploy\own-server\rms.ps1 backup      # cold backup into backups\own-server\<date-time>\
.\deploy\own-server\rms.ps1 update      # after git pull: rebuild, apply new migrations, restart
```

Health check: `https://<rms address>/api/v1/health` answers `{"status":"ok",...}`.

## Run on a new machine

Choose **A** to move / reinstall the live server, **B** for a developer laptop.

### A. New server PC (Docker – recommended)

Prerequisites: Windows 10/11, WSL2 (`wsl --install`, reboot), Docker Desktop, Git, Supabase CLI
(`scoop install supabase`), PowerShell 5.1+.

```powershell
git clone https://github.com/Hicksindia123/rms.git C:\RMS
cd C:\RMS
git checkout main

# Fresh install (empty database):
.\deploy\own-server\rms.ps1 init -Domain <your-domain>   # writes deploy\own-server\.env (secrets, never committed)
#   then put SUPER_ADMIN_EMAIL / SUPER_ADMIN_NAME in deploy\own-server\.env
.\deploy\own-server\rms.ps1 up
.\deploy\own-server\rms.ps1 install                     # migrations, masters, catalogue, Super Admin
.\deploy\own-server\rms.ps1 domain -Domain <your-domain> -TunnelToken <cloudflare tunnel token>

# OR move the existing server (keeps all data):
#   copy deploy\own-server\.env and a backup folder from the old PC, then
.\deploy\own-server\rms.ps1 up
.\deploy\own-server\rms.ps1 restore -From <backup folder>
```

Trade-off: Docker reproduces the whole stack (database, login, storage, API, web, tunnel) with one
script and no local toolchain; it needs Docker Desktop (about 8 GB RAM for WSL) and the `.env`
secrets file, which must be kept safe (without it backups cannot be restored).

### B. Developer laptop (local Supabase + dev servers)

Prerequisites: Node 20+, pnpm 9, Python 3.12, uv, Docker Desktop, Supabase CLI, Git
(full table: `docs/SETUP.md`).

```bash
git clone https://github.com/Hicksindia123/rms.git && cd rms
cd backend && uv sync && cp .env.example .env && cd ..         # fill backend/.env (names only in the example)
cd frontend && pnpm install && cp .env.example .env.local && cd ..
supabase start
scripts/reset-db.ps1 -SkipBackup        # migrations + seed + test users (Windows; scripts/reset-db.sh elsewhere)
scripts/dev.ps1                          # API on :8000, web on http://localhost:5173
scripts/test-all.ps1                     # all automated checks
```

---
name: rms-supabase-persistence
description: How RMS persists data - Supabase Postgres migrations, rms_private locked functions, guard triggers, rms_move_stock, FastAPI router/service/repository, Idempotency-Key, config-driven codes, and the local test commands on this Windows machine. Use before adding tables, guards, ledgers or endpoints.
---

# RMS persistence (detected stack, 2026-12-18)

Stack: React 18 + TS (Vite, pnpm) | Python 3.12 FastAPI + Pydantic v2 + SQLAlchemy (no ORM schema)
| Supabase Postgres (RLS, `rms_private` schema for locked functions). No Sheets / Apps Script.

## Schema
- New file `supabase/migrations/<YYYYMMDDhhmmss>_decNN_<topic>.sql`; never edit an applied one.
- Guards = triggers / CHECKs / `security definer` functions in `rms_private` with
  `set search_path = ''`, AND the same check in the backend service (CLAUDE.md c).
- Stock: only `rms_private.rms_move_stock`; ledgers append-only.
- Status changes of a goods slip pass the G-03 transition trigger (`rms_private` chain); extend it
  in a new migration when adding a status or exit.
- Business values in config tables: `item_field_library` (field_group CATEGORISATION / DEPARTMENT /
  ACTION), `department_outcome_heads`, `intermediate_stores` + `intermediate_store_category_map`,
  `system_settings`. Logic keys off codes.
- Catalogue-dependent migrations follow the `rms_private.apply_*_decNN()` + snippet pattern
  (`supabase/snippets/release_<date>_decNN_*.sql`).

## Backend
`backend/app/modules/<m>/{router,schemas,service,repository}.py`; router no SQL; service one tx per
command + `Idempotency-Key`; cross-module = service to service. Error envelope
`{error:{code,message,details,request_id}}`.

## Local commands (this machine)
- No `uv`: `backend/.venv/Scripts/{pytest,ruff,mypy,uvicorn}.exe`.
- Start Docker Desktop before `supabase`; app checks need `scripts/reset-db.ps1 -SkipBackup`.
- `supabase test db` (pgTAP), `pnpm lint|typecheck|test`, `scripts/test-all.ps1`.
- Full pytest ~15-26 min.

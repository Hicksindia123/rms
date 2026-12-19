# Vendored: Supabase self-hosting files

Copied **unmodified** from https://github.com/supabase/supabase, tag `v1.26.08`
(commit `86854671e95be31e24fa0785cded0579fe692fcb`), folder `docker/`. Only these were kept: `docker-compose.yml`, `.env.example`,
`.gitignore`, `README.md`, `CONFIG.md`, `versions.md`, `volumes/` (without the sample
`functions/hello`) and `utils/`.

Do not edit files here. RMS changes live in `../compose.own-server.yml` (an override file) and
`../.env` (generated on the server, never committed). To update Supabase: replace this folder
with a newer tag, read its CHANGELOG, and test the whole stack before restarting production.

"""Own_Server: write deploy/own-server/.env (all secrets generated here, never committed).

Run through the RMS backend image so the server needs no Python of its own (rms.ps1 init does
this). Starts from the vendored Supabase .env.example (so new upstream settings are kept), replaces
every secret with a freshly generated one, sets the public URLs, and appends the RMS section.

    python generate_env.py --domain example.com            # https://rms. / api. / sb.example.com
    python generate_env.py --domain example.com --one-address   # ONE fixed address https://rms.example.com
    python generate_env.py --quick                         # one address: Cloudflare Quick Tunnel
    python generate_env.py --local                         # http://localhost:18080 / 18081 / 18082
    python generate_env.py --switch-domain example.com     # existing .env -> one fixed address

Refuses to overwrite an existing .env: losing it means losing the database password and the key
that signs every login. --switch-domain is the one exception: it keeps every secret, changes only
the public-address lines (and the tunnel token, from the CLOUDFLARE_TUNNEL_TOKEN environment
variable when set) and first saves the old file as .env.before-domain-<time>.
"""

from __future__ import annotations

import argparse
import os
import re
import secrets
import sys
import time
from pathlib import Path

import jwt

TEN_YEARS = 10 * 365 * 24 * 3600


def _hex(nbytes: int) -> str:
    return secrets.token_hex(nbytes)


def _api_key(role: str, secret: str) -> str:
    """Supabase legacy API key: an HS256 JWT with the role claim (anon / service_role)."""
    now = int(time.time())
    return jwt.encode(
        {"role": role, "iss": "supabase", "iat": now, "exp": now + TEN_YEARS},
        secret,
        algorithm="HS256",
    )


QUICK_BASE = "http://localhost:18090"


def _domain(raw: str) -> str:
    domain = raw.strip().lower().rstrip(".")
    if not re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)+", domain):
        sys.exit(f"Not a domain name: {raw!r}")
    return domain


def _sub(raw: str) -> str:
    sub = raw.strip().lower()
    if not re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?", sub):
        sys.exit(f"Not a sub-domain: {raw!r}")
    return sub


def edge_url_values(web_url: str) -> dict[str, str]:
    """ONE fixed address (`edge` mode): a named Cloudflare Tunnel sends https://rms.<domain> to
    rms-edge, which serves the web app at /, the API at /api and only /auth/v1, /storage/v1 and
    /realtime/v1 of Supabase (gateway/edge.conf). The web build stays `same-origin`, so the image
    is the same as in quick mode and nothing is rebuilt for a new address."""
    return {
        "SUPABASE_PUBLIC_URL": web_url,
        "API_EXTERNAL_URL": f"{web_url}/auth/v1",
        "SITE_URL": web_url,
        "ADDITIONAL_REDIRECT_URLS": f"{web_url}/reset-password",
        "RMS_PUBLIC_MODE": "edge",
        "RMS_WEB_URL": web_url,
        "RMS_API_URL": f"{web_url}/api",
        "RMS_WEB_API_URL": "same-origin",
        "RMS_WEB_SUPABASE_URL": "same-origin",
        "RMS_API_SUPABASE_PUBLIC_URL": "",
        "STORAGE_LINKS_RELATIVE": "true",
    }


def switch_to_domain(env_text: str, web_url: str, tunnel_token: str = "") -> str:
    """Rewrite the public-address lines of an existing .env for one fixed address; every other
    line (all secrets included) is kept as it is. A key missing from the file is appended."""
    values = edge_url_values(web_url)
    if tunnel_token:
        values["CLOUDFLARE_TUNNEL_TOKEN"] = tunnel_token
    if not re.search(r"^RMS_PUBLIC_MODE=", env_text, flags=re.M):
        sys.exit("This .env has no RMS section (RMS_PUBLIC_MODE): not written by rms.ps1 init.")
    out: list[str] = []
    seen: set[str] = set()
    for line in env_text.splitlines():
        m = re.match(r"^([A-Z0-9_]+)=", line)
        if m and m.group(1) in values and m.group(1) not in seen:
            out.append(f"{m.group(1)}={values[m.group(1)]}")
            seen.add(m.group(1))
        else:
            out.append(line)
    missing = [k for k in values if k not in seen]
    if missing:
        out += ["", "# Set by generate_env.py --switch-domain"]
        out += [f"{k}={values[k]}" for k in missing]
    return "\n".join(out) + "\n"


def _urls(args: argparse.Namespace) -> dict[str, str]:
    if args.quick:
        # One edge address (rms-edge); the public Quick Tunnel address is not known in advance.
        return {"web": QUICK_BASE, "api": f"{QUICK_BASE}/api", "sb": QUICK_BASE}
    if args.local:
        return {
            "web": "http://localhost:18080",
            "api": "http://localhost:18081",
            "sb": "http://localhost:18082",
        }
    domain = _domain(args.domain)
    if args.one_address:
        base = f"https://{_sub(args.web)}.{domain}"
        return {"web": base, "api": f"{base}/api", "sb": base}
    return {
        "web": f"https://{args.web}.{domain}",
        "api": f"https://{args.api}.{domain}",
        "sb": f"https://{args.sb}.{domain}",
    }


def build(example: str, args: argparse.Namespace) -> str:
    urls = _urls(args)
    jwt_secret = secrets.token_urlsafe(48)  # 64 characters
    values = {
        # Supabase secrets (names as in the vendored .env.example)
        "POSTGRES_PASSWORD": _hex(24),
        "JWT_SECRET": jwt_secret,
        "ANON_KEY": _api_key("anon", jwt_secret),
        "SERVICE_ROLE_KEY": _api_key("service_role", jwt_secret),
        "DASHBOARD_USERNAME": "rms-admin",
        "DASHBOARD_PASSWORD": secrets.token_urlsafe(24),
        "SECRET_KEY_BASE": secrets.token_urlsafe(48),
        "REALTIME_DB_ENC_KEY": _hex(8),  # exactly 16 characters
        "VAULT_ENC_KEY": _hex(16),  # exactly 32 characters
        "PG_META_CRYPTO_KEY": secrets.token_urlsafe(32),
        "LOGFLARE_PUBLIC_ACCESS_TOKEN": secrets.token_urlsafe(32),
        "LOGFLARE_PRIVATE_ACCESS_TOKEN": secrets.token_urlsafe(32),
        "S3_PROTOCOL_ACCESS_KEY_ID": _hex(16),
        "S3_PROTOCOL_ACCESS_KEY_SECRET": _hex(32),
        "MINIO_ROOT_PASSWORD": _hex(16),
        "POOLER_TENANT_ID": "rms",
        # URLs
        "SUPABASE_PUBLIC_URL": urls["sb"],
        "API_EXTERNAL_URL": f"{urls['sb']}/auth/v1",
        "SITE_URL": urls["web"],
        "ADDITIONAL_REDIRECT_URLS": f"{urls['web']}/reset-password",
        # Auth: users are created by the RMS administrator only (no self sign-up, no phone, no
        # anonymous users); no outgoing mail is needed for that.
        "DISABLE_SIGNUP": "true",
        "ENABLE_EMAIL_SIGNUP": "true",
        "ENABLE_EMAIL_AUTOCONFIRM": "true",
        "ENABLE_PHONE_SIGNUP": "false",
        "ENABLE_PHONE_AUTOCONFIRM": "false",
        "ENABLE_ANONYMOUS_USERS": "false",
        "OPENAI_API_KEY": "",
        "STUDIO_DEFAULT_ORGANIZATION": "Hicks India",
        "STUDIO_DEFAULT_PROJECT": "RMS",
        # Kong (gateway) on this machine only: 127.0.0.1:18000 (compose.own-server.yml)
        "KONG_HTTP_PORT": "18000",
        "KONG_HTTPS_PORT": "18443",
    }
    out: list[str] = []
    seen: set[str] = set()
    for line in example.splitlines():
        m = re.match(r"^([A-Z0-9_]+)=", line)
        if m and m.group(1) in values:
            key = m.group(1)
            out.append(f"{key}={values[key]}")
            seen.add(key)
        else:
            out.append(line)
    missing = sorted(set(values) - seen)
    if missing:
        out += ["", "# Not in the upstream .env.example (set by RMS)"]
        out += [f"{k}={values[k]}" for k in missing]

    one = args.quick or args.one_address  # one address through rms-edge, same-origin web build
    mode = "quick" if args.quick else ("local" if args.local else ("edge" if one else "domain"))
    same = "same-origin"
    out += [
        "",
        "############",
        "# RMS (Own_Server) - generated by deploy/own-server/scripts/generate_env.py",
        "############",
        "# domain = rms./api./sb.<domain> via a named Cloudflare Tunnel; edge = ONE fixed address",
        "# https://rms.<domain> (named Cloudflare Tunnel to rms-edge); quick = one address via a",
        "# Cloudflare Quick Tunnel (changes at every start); local = localhost dry run",
        f"RMS_PUBLIC_MODE={mode}",
        f"RMS_WEB_URL={urls['web']}",
        f"RMS_API_URL={urls['api']}",
        "# Baked into the web build: a URL, or same-origin (the address the app is opened from)",
        f"RMS_WEB_API_URL={same if one else urls['api']}",
        f"RMS_WEB_SUPABASE_URL={same if one else urls['sb']}",
        "# Storage links for browsers: public Supabase address, or path-only (quick / edge)",
        f"RMS_API_SUPABASE_PUBLIC_URL={'' if one else urls['sb']}",
        f"STORAGE_LINKS_RELATIVE={'true' if one else 'false'}",
        f"RMS_API_DB_PASSWORD={_hex(24)}",
        "# Database port for backups / migrations, bound to 127.0.0.1 only",
        "RMS_DB_ADMIN_PORT=55432",
        "# Cloudflare Tunnel token (Zero Trust -> Networks -> Tunnels). Empty = no tunnel.",
        "CLOUDFLARE_TUNNEL_TOKEN=",
        "# First Super Admin (bootstrap only; remove the password after the first sign-in)",
        "SUPER_ADMIN_EMAIL=",
        "SUPER_ADMIN_NAME=RMS Super Admin",
        "SUPER_ADMIN_PASSWORD=",
        "",
    ]
    return "\n".join(out)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--domain", help="the company domain, e.g. example.com")
    target.add_argument("--local", action="store_true", help="localhost dry run (no domain)")
    target.add_argument(
        "--quick", action="store_true", help="no domain: one address via a Cloudflare Quick Tunnel"
    )
    target.add_argument(
        "--switch-domain",
        metavar="DOMAIN",
        help="existing .env -> one fixed address https://<web>.<DOMAIN> (secrets kept)",
    )
    parser.add_argument(
        "--one-address",
        action="store_true",
        help="with --domain: one address https://<web>.<domain> instead of three sub-domains",
    )
    parser.add_argument("--web", default="rms", help="sub-domain of the web app (default rms)")
    parser.add_argument("--api", default="api", help="sub-domain of the API (default api)")
    parser.add_argument("--sb", default="sb", help="sub-domain of Supabase (default sb)")
    parser.add_argument("--example", default="supabase/.env.example")
    parser.add_argument("--out", default=".env")
    args = parser.parse_args()
    if args.one_address and not args.domain:
        sys.exit("--one-address needs --domain")

    out = Path(args.out)
    if args.switch_domain:
        if not out.exists():
            sys.exit(f"{out} does not exist: nothing to switch (run rms.ps1 init first)")
        web_url = f"https://{_sub(args.web)}.{_domain(args.switch_domain)}"
        old = out.read_text(encoding="utf-8")
        new = switch_to_domain(old, web_url, os.environ.get("CLOUDFLARE_TUNNEL_TOKEN", "").strip())
        backup = out.with_name(f"{out.name}.before-domain-{time.strftime('%Y%m%d-%H%M%S')}")
        backup.write_text(old, encoding="utf-8")
        out.write_text(new, encoding="utf-8")
        print(f"Saved the old file as {backup.name}. {out} now serves {web_url} (secrets kept).")
        return
    if out.exists():
        sys.exit(
            f"{out} exists: it holds the database password and the login signing key. "
            "Not overwritten."
        )
    out.write_text(build(Path(args.example).read_text(encoding="utf-8"), args), encoding="utf-8")
    print(f"Wrote {out}. Keep a copy in the company password manager; never commit it.")


if __name__ == "__main__":
    main()

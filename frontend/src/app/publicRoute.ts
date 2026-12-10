// DEC-83/84: which addresses open the public Product Registration page (no login).
const CODE = '([0-9A-Za-z]{10,12})';
// `/?r=<code>`: printed in QR codes since DEC-84. The site root is a real file on every static
// host, so the code survives whatever the host's SPA fallback does (Render 301-redirected
// `/r/<code>` to /index.html, dropping the code). Also on /index.html in case of such a redirect.
const PUBLIC_ROOT = /^\/(?:index\.html)?$/;
const PUBLIC_QUERY = new RegExp(`^${CODE}$`);
// `/r/<code>` (labels printed before DEC-84); `#/r/<code>` in case a link was built on a hash route.
const PUBLIC_PATH = new RegExp(`^/r/${CODE}/?$`);
const PUBLIC_HASH = new RegExp(`^#/r/${CODE}/?(?:[?].*)?$`);

/** The registration code of the current address, or null for the portal. */
export function publicRegistrationCode(
  loc: Pick<Location, 'pathname' | 'hash'> & { search?: string },
): string | null {
  const query = PUBLIC_ROOT.test(loc.pathname)
    ? PUBLIC_QUERY.exec(new URLSearchParams(loc.search ?? '').get('r') ?? '')?.[1]
    : undefined;
  const code = query ?? PUBLIC_PATH.exec(loc.pathname)?.[1] ?? PUBLIC_HASH.exec(loc.hash)?.[1];
  return code ? code.toUpperCase() : null;
}

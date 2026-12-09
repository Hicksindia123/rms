// DEC-83: which addresses open the public Product Registration page (no login).
const CODE = '([0-9A-Za-z]{10,12})';
// `/r/<code>` (printed links); `#/r/<code>` too, in case a link was built on a hash-route address.
const PUBLIC_PATH = new RegExp(`^/r/${CODE}/?$`);
const PUBLIC_HASH = new RegExp(`^#/r/${CODE}/?(?:[?].*)?$`);

/** The registration code of the current address, or null for the portal. */
export function publicRegistrationCode(loc: Pick<Location, 'pathname' | 'hash'>): string | null {
  const code = PUBLIC_PATH.exec(loc.pathname)?.[1] ?? PUBLIC_HASH.exec(loc.hash)?.[1];
  return code ? code.toUpperCase() : null;
}

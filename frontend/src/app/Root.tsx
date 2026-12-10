import { lazy, Suspense } from 'react';

import { App } from '@/app/App';
import { publicRegistrationCode } from '@/app/publicRoute';

// DEC-83/84: a scanned product QR opens `/?r=<code>` (or older `/r/<code>`) — the public Product Registration page, open to
// anyone: no RMS login, no portal shell, its own lazily loaded chunk. It is decided here, BEFORE
// the portal (and its sign-in) is mounted. Everything else is the portal.
const PublicRegistrationPage = lazy(() =>
  import('@/features/product-registration/public/PublicRegistrationPage').then((m) => ({
    default: m.PublicRegistrationPage,
  })),
);

export function Root() {
  const token = publicRegistrationCode(window.location);
  if (token) {
    return (
      <Suspense fallback={null}>
        <PublicRegistrationPage token={token} />
      </Suspense>
    );
  }
  return <App />;
}

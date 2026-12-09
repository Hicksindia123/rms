import { lazy, Suspense } from 'react';

import { App } from '@/app/App';

// DEC-83: a scanned product QR opens `/r/<code>` — the public Product Registration page, with no
// RMS login and no portal shell (its own lazily loaded chunk). Everything else is the portal.
const PublicRegistrationPage = lazy(() =>
  import('@/features/product-registration/public/PublicRegistrationPage').then((m) => ({
    default: m.PublicRegistrationPage,
  })),
);

const PUBLIC_PATH = /^\/r\/([0-9A-Za-z]{10,12})\/?$/;

export function Root() {
  const token = PUBLIC_PATH.exec(window.location.pathname)?.[1];
  if (token) {
    return (
      <Suspense fallback={null}>
        <PublicRegistrationPage token={token.toUpperCase()} />
      </Suspense>
    );
  }
  return <App />;
}

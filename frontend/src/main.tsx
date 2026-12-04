import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from '@/app/App';
// Self-hosted variable fonts (DEC-79: no external font CDN). Body Inter, display Plus Jakarta Sans,
// mono JetBrains Mono; families are referenced through --font-* in tokens.css.
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
// DEC-79 cascade order (docs/UI_TRANSFORMATION_PROMPT.md §4.1).
import '@/styles/tokens.css';
import '@/styles/base.css';
import '@/styles/tailwind.css';
import '@/styles/components.css';
import '@/styles/legacy.css';
import '@/styles/print.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found in index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

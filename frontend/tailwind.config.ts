import type { Config } from 'tailwindcss';
import plugin from 'tailwindcss/plugin';

/**
 * Tailwind theme = design tokens (DEC-79, src/styles/tokens.css is the only source). Every colour
 * is `hsl(var(--token) / <alpha-value>)`, so opacity modifiers work and `.dark` flips everything.
 * Tailwind stays 3.4 with preflight off (base.css carries the mini-preflight).
 */
const tone = (name: string) => ({
  DEFAULT: `hsl(var(--${name}) / <alpha-value>)`,
  soft: `hsl(var(--${name}-soft) / <alpha-value>)`,
  border: `hsl(var(--${name}-border) / <alpha-value>)`,
  fg: `hsl(var(--${name}-fg) / <alpha-value>)`,
  // pre-DEC-79 names, still used (bg-success-bg, text-warning-foreground …)
  bg: `hsl(var(--${name}-soft) / <alpha-value>)`,
  foreground: `hsl(var(--${name}-fg) / <alpha-value>)`,
});

const scale = (prefix: string, steps: readonly string[]) =>
  Object.fromEntries(steps.map((s) => [s, `hsl(var(--${prefix}-${s}) / <alpha-value>)`]));

const INK_STEPS = [
  '0',
  '25',
  '50',
  '100',
  '150',
  '200',
  '250',
  '300',
  '400',
  '500',
  '600',
  '700',
  '800',
  '900',
  '950',
] as const;
const BRAND_STEPS = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];
const BRAND = scale('brand', BRAND_STEPS);

const MODULES = [
  'inward',
  'unboxing',
  'inspection',
  'store',
  'approvals',
  'commercial',
  'outward',
  'ecommerce',
  'inventory',
  'insight',
  'admin',
] as const;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  corePlugins: { preflight: false },
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
        display: ['var(--font-display)'],
        mono: ['var(--font-mono)'],
      },
      fontSize: {
        // §3.2 type scale (new names; Tailwind's xs / sm / base … keep their values until the
        // kit and screens move onto these in Phases 2-5).
        display: ['var(--text-display)', { lineHeight: '1.15', letterSpacing: '-0.025em' }],
        h1: ['var(--text-h1)', { lineHeight: '1.2', letterSpacing: '-0.02em' }],
        h2: ['var(--text-h2)', { lineHeight: '1.3', letterSpacing: '-0.015em' }],
        h3: ['var(--text-h3)', { lineHeight: '1.4' }],
        body: ['var(--text-body)', { lineHeight: '1.55' }],
        overline: [
          'var(--text-overline)',
          { lineHeight: '1.2', letterSpacing: '0.08em', fontWeight: '600' },
        ],
      },
      colors: {
        ink: scale('ink', INK_STEPS),
        // Brand scale. Tailwind blue + indigo stay aliases of it until Phase 8 (forces tokens).
        brand: BRAND,
        blue: BRAND,
        indigo: BRAND,
        hicks: {
          DEFAULT: 'hsl(var(--hicks) / <alpha-value>)',
          600: 'hsl(var(--hicks) / <alpha-value>)',
        },
        canvas: 'hsl(var(--canvas) / <alpha-value>)',
        background: 'hsl(var(--canvas) / <alpha-value>)',
        surface: {
          DEFAULT: 'hsl(var(--surface) / <alpha-value>)',
          raised: 'hsl(var(--raised) / <alpha-value>)',
          sunken: 'hsl(var(--sunken) / <alpha-value>)',
        },
        raised: 'hsl(var(--raised) / <alpha-value>)',
        sunken: 'hsl(var(--sunken) / <alpha-value>)',
        border: {
          DEFAULT: 'hsl(var(--border) / <alpha-value>)',
          subtle: 'hsl(var(--border) / <alpha-value>)',
          strong: 'hsl(var(--border-strong) / <alpha-value>)',
          focus: 'hsl(var(--border-focus) / <alpha-value>)',
        },
        foreground: {
          DEFAULT: 'hsl(var(--fg) / <alpha-value>)',
          muted: 'hsl(var(--fg-muted) / <alpha-value>)',
          subtle: 'hsl(var(--ink-700) / <alpha-value>)',
        },
        primary: {
          DEFAULT: 'hsl(var(--brand-600) / <alpha-value>)',
          hover: 'hsl(var(--brand-700) / <alpha-value>)',
          subtle: 'hsl(var(--brand-50) / <alpha-value>)',
          foreground: 'hsl(var(--fg-on-brand) / <alpha-value>)',
        },
        success: tone('success'),
        warning: tone('warning'),
        danger: tone('danger'),
        info: tone('info'),
        pending: tone('pending'),
        neutral: tone('neutral'),
        module: {
          DEFAULT: 'hsl(var(--module-accent) / <alpha-value>)',
          soft: 'hsl(var(--module-accent-soft) / <alpha-value>)',
          ...Object.fromEntries(MODULES.map((m) => [m, `hsl(var(--accent-${m}) / <alpha-value>)`])),
        },
        // --- Transitional aliases (DEC-79 Phase 1): shadcn-style names used by a few screens
        // compiled to nothing (no such theme keys), e.g. missed days on the container-audit
        // calendar never coloured. They now resolve to tokens; the screens move to the real
        // token names in their wave and these go in Phase 8.
        muted: {
          DEFAULT: 'hsl(var(--raised) / <alpha-value>)',
          foreground: 'hsl(var(--fg-muted) / <alpha-value>)',
        },
        card: {
          DEFAULT: 'hsl(var(--surface) / <alpha-value>)',
          foreground: 'hsl(var(--fg) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'hsl(var(--raised) / <alpha-value>)',
          foreground: 'hsl(var(--fg) / <alpha-value>)',
        },
        secondary: {
          DEFAULT: 'hsl(var(--ink-100) / <alpha-value>)',
          foreground: 'hsl(var(--fg) / <alpha-value>)',
        },
        destructive: {
          DEFAULT: 'hsl(var(--danger) / <alpha-value>)',
          foreground: 'hsl(var(--fg-on-brand) / <alpha-value>)',
        },
        popover: {
          DEFAULT: 'hsl(var(--surface) / <alpha-value>)',
          foreground: 'hsl(var(--fg) / <alpha-value>)',
        },
        input: 'hsl(var(--border-strong) / <alpha-value>)',
      },
      borderRadius: {
        xs: 'var(--radius-xs)',
        sm: 'var(--radius-sm)',
        md: 'var(--radius-md)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
        chip: 'var(--radius-chip)',
        input: 'var(--radius-input)',
        control: 'var(--radius-control)',
        card: 'var(--radius-card)',
        dialog: 'var(--radius-dialog)',
      },
      boxShadow: {
        // xs exists in Tailwind 4 only; StateViews used it (compiled to nothing until now).
        xs: 'var(--shadow-xs)',
        focus: 'var(--ring-focus)',
        // kit elevation scale (§3.4); Tailwind's own shadow-sm / md / lg keep their values
        'elev-sm': 'var(--shadow-sm)',
        'elev-md': 'var(--shadow-md)',
        'elev-lg': 'var(--shadow-lg)',
        'elev-xl': 'var(--shadow-xl)',
        subtle: 'var(--shadow-subtle)',
        card: 'var(--shadow-card)',
        popover: 'var(--shadow-popover)',
        dialog: 'var(--shadow-dialog)',
        glow: '0 8px 24px -6px hsl(var(--brand-600) / 0.45)',
      },
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        overlay: 'var(--ease-overlay)',
      },
      keyframes: {
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'scale-in': {
          from: { opacity: '0', transform: 'scale(0.97)' },
          to: { opacity: '1', transform: 'scale(1)' },
        },
        'slide-in-right': {
          from: { transform: 'translateX(100%)' },
          to: { transform: 'translateX(0)' },
        },
        'slide-in-bottom': {
          from: { transform: 'translateY(100%)' },
          to: { transform: 'translateY(0)' },
        },
        shimmer: {
          from: { backgroundPosition: '-200% 0' },
          to: { backgroundPosition: '200% 0' },
        },
      },
      animation: {
        'fade-up': 'fade-up 0.35s cubic-bezier(0.16, 1, 0.3, 1) both',
        'fade-in': 'fade-in var(--duration-overlay) var(--ease-overlay) both',
        'scale-in': 'scale-in var(--duration-overlay) var(--ease-overlay) both',
        'slide-in-right': 'slide-in-right var(--duration-overlay) var(--ease-overlay) both',
        'slide-in-bottom': 'slide-in-bottom var(--duration-overlay) var(--ease-overlay) both',
        shimmer: 'shimmer 1.6s linear infinite',
      },
    },
  },
  plugins: [
    // Touch vs mouse sizing (rule h: >= 44 px on coarse pointers; compact allowed on fine).
    plugin((api) => {
      api.addVariant('pointer-coarse', '@media (pointer: coarse)');
      api.addVariant('pointer-fine', '@media (pointer: fine)');
    }),
  ],
} satisfies Config;

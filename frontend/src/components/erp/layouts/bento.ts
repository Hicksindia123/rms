/** Bento span per widget size (S / M / L / XL come from the dashboard configuration). */
export const BENTO_SPAN: Record<string, string> = {
  S: 'md:col-span-3 xl:col-span-3',
  M: 'md:col-span-3 xl:col-span-6',
  L: 'md:col-span-6 xl:col-span-8',
  XL: 'md:col-span-6 xl:col-span-12',
};

export function bentoSpan(size: string | null | undefined): string {
  return BENTO_SPAN[(size ?? 'M').toUpperCase()] ?? BENTO_SPAN.M ?? '';
}

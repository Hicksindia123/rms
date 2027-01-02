import type { ComboboxOption } from '@/components/ui';

import { ecomApi } from './api';

/** Products of ours for a search field. */
export const loadProducts = async (q: string): Promise<ComboboxOption[]> =>
  (await ecomApi.products(q)).map((p) => ({ value: p.id, label: p.name, sublabel: p.code }));

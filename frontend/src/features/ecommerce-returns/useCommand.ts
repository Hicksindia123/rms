import { useRef, useState } from 'react';

import { newIdempotencyKey, toApiError, type ApiError } from '@/lib/api/client';

/** One command at a time; a new Idempotency-Key after every answer (G-16). */
export function useCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const key = useRef(newIdempotencyKey());
  const run = async (what: string, work: (key: string) => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await work(key.current);
      setDone(what);
      return true;
    } catch (err) {
      console.error('Online returns step failed', { what, err });
      setError(toApiError(err));
      return false;
    } finally {
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  };
  return { busy, error, done, run };
}

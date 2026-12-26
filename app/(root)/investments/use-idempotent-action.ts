"use client";

import * as React from "react";
import { newIdempotencyKey } from "./amount-input";

/**
 * Wraps a trade action so every submission carries an `idempotencyKey` (F4).
 *
 * The key is made on the first submit (never during render, so server and
 * client markup match) and kept until a submission succeeds: a retry after a
 * failure or a dropped connection resends the same key, and the next real
 * entry gets a new one. The server only enforces it once batch C's unique
 * constraint lands; until then the disabled submit button is the guard.
 */
export function useIdempotentAction<S extends { ok: boolean } | null>(
  action: (previous: S, formData: FormData) => Promise<S>,
): (previous: S, formData: FormData) => Promise<S> {
  const key = React.useRef<string | null>(null);
  return React.useCallback(
    async (previous: S, formData: FormData) => {
      key.current ??= newIdempotencyKey();
      formData.set("idempotencyKey", key.current);
      const result = await action(previous, formData);
      if (result?.ok) key.current = null;
      return result;
    },
    [action],
  );
}

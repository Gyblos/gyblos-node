import { useCallback, useEffect, useRef, useState } from 'react';

import {
  emptyUsdcApi,
  parseUsdcApiState,
  USDC_API,
  USDC_API_ACTION,
  type UsdcApiState,
} from '../usdc-api-model';

declare global {
  interface Window {
    desktopUsdcApiKeys?: {
      run(input: unknown): Promise<UsdcApiState>;
    };
  }
}
export async function keyReviewStatus(policyId: string | undefined) {
  try {
    const state = parseUsdcApiState(
      await window.desktopUsdcApiKeys?.run({
        action: USDC_API_ACTION.CHECK_PAYMENTS,
        policyId,
      }),
    );
    if (
      policyId &&
      state.policyId === policyId &&
      state.snapshot &&
      !state.error
    )
      return state.snapshot.blocked
        ? 'The API key ledger still requires review.'
        : 'The API key ledger currently allows new requests.';
  } catch {
    return 'Could not confirm the API key ledger status.';
  }
  return 'Could not confirm the API key ledger status.';
}

export function useUsdcApiKeys() {
  const [state, setState] = useState(emptyUsdcApi);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const policyId = useRef<string | null>(null);
  const run = useCallback(async (input: unknown) => {
    if (running.current) return null;
    running.current = true;
    if (mounted.current) setBusy(true);
    try {
      if (!window.desktopUsdcApiKeys)
        throw new Error('Buyer bridge unavailable');
      const request =
        input &&
        typeof input === 'object' &&
        'action' in input &&
        input.action !== USDC_API_ACTION.STATUS
          ? { ...input, policyId: policyId.current }
          : input;
      const result = parseUsdcApiState(
        await window.desktopUsdcApiKeys.run(request),
      );
      policyId.current = result.policyId;
      if (mounted.current) setState(result);
      return result;
    } catch {
      if (mounted.current)
        setState((old) => ({
          ...old,
          error: 'Could not confirm key status. Refresh before using the API.',
        }));
      return null;
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);
  const dismissCreated = useCallback(async (id: string) => {
    const policy = policyId.current;
    if (!policy || !window.desktopUsdcApiKeys) return;
    try {
      const result = parseUsdcApiState(
        await window.desktopUsdcApiKeys.run({
          action: USDC_API_ACTION.FINISH_CREATE,
          id,
          policyId: policy,
        }),
      );
      if (mounted.current) setState(result);
    } catch {
      if (mounted.current)
        setState((old) => ({
          ...old,
          error: 'Could not confirm key status. Refresh before using the API.',
        }));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void run({ action: USDC_API_ACTION.STATUS });
    const interval = window.setInterval(() => {
      void run({ action: USDC_API_ACTION.STATUS });
    }, USDC_API.POLL_MS);
    return () => {
      mounted.current = false;
      window.clearInterval(interval);
    };
  }, [run]);
  return { state, busy, run, dismissCreated };
}

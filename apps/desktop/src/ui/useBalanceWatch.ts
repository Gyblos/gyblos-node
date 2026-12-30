import { useEffect } from 'react';

import { watchBalance } from './balance-watch';
import { watchJournal } from './journal-watch';
import { observeBuyerFunding } from './useBuyerFunding';

export function useBalanceWatch(payer: string | undefined) {
  useEffect(() => {
    if (!payer) return;
    return watchBalance(async () => {
      const { funding } = await observeBuyerFunding(payer);
      return funding?.balanceAtomic ?? null;
    });
  }, [payer]);
  useEffect(() => {
    if (payer) return watchJournal(() => void observeBuyerFunding(payer));
  }, [payer]);
}

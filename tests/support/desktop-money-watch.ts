import { useBalanceWatch } from '@gyblos/desktop/use-balance-watch';

import { MONEY_CASE, moneyChannel, wallet } from './desktop-money-case';
import { seen, SETTLE_MS, sleep } from './desktop-money-host';

export function WatchedWallet({ payer }: { payer: string }) {
  const watched = location.hash.slice(1) === MONEY_CASE.WATCH_RETURN;
  useBalanceWatch(watched ? payer : undefined);
  return null;
}

function show(visible: boolean) {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: !visible,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function hide() {
  show(false);
  await sleep(SETTLE_MS);
  seen.reads = 0;
  await sleep(SETTLE_MS);
  seen.watched = seen.reads;
}

export const watchCases = (
  setBusy: (busy: boolean) => void,
): Record<string, () => Promise<void>> => ({
  [MONEY_CASE.WATCH_RETURN]: async () => {
    seen.reads = 0;
    await sleep(SETTLE_MS);
    seen.quiet = seen.reads;
    await hide();
    wallet.atomic = '5000000';
    show(true);
    await sleep(SETTLE_MS);
    show(false);
  },
  [MONEY_CASE.WATCH_OUTAGE]: async () => {
    wallet.atomic = null;
    setBusy(true);
    await sleep(SETTLE_MS);
    setBusy(false);
    await sleep(SETTLE_MS);
    await hide();
    wallet.atomic = '5000000';
    show(true);
    await sleep(SETTLE_MS);
  },
  [MONEY_CASE.WATCH_DEPOSIT]: async () => {
    setBusy(true);
    await sleep(SETTLE_MS);
    show(false);
    seen.reads = 0;
    wallet.atomic = '1000000';
    wallet.channels = [moneyChannel(false)];
    setBusy(false);
    await sleep(SETTLE_MS);
    seen.watched = seen.reads;
    show(true);
    await sleep(SETTLE_MS);
  },
});

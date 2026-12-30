import { CHANNEL_SCAN } from '../channels-model';
import { everyWhileVisible, whenVisible } from './balance-watch';
import { CHANNEL_ROWS, channelMoneyKey } from './channel-rows';
import { QUESTION_PHASE, questionPhase } from './question-phase';

const listeners = new Set<() => void>();

export function onJournalChange(run: () => void) {
  listeners.add(run);
  return () => void listeners.delete(run);
}

export function watchJournal(readBalance: () => void) {
  let last: string | null = null;
  let live = true;
  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    const list = await window.desktopChannels
      ?.list({ scan: CHANNEL_SCAN.JOURNAL, shown: null })
      .catch(() => null);
    checking = false;
    const key = channelMoneyKey(list ?? null);
    if (!live || key === null || key === last) return;
    const first = last === null;
    last = key;
    if (first) return;
    for (const listener of [...listeners]) listener();
    if (questionPhase() !== QUESTION_PHASE.SENDING) readBalance();
  };
  const cancel = whenVisible(() => void check());
  const stop = everyWhileVisible(
    CHANNEL_ROWS.preparedPollMs,
    () => void check(),
  );
  return () => {
    live = false;
    cancel();
    stop();
  };
}

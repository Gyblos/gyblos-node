import { usdcAmount } from './desktop-journey-amount';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_FIGURES,
  JOURNEY_TEXT,
  JOURNEY_TIMES,
} from './desktop-journey-constants';
import type { JourneyNetwork } from './desktop-journey-network';
import type { JourneyReport } from './desktop-journey-report';
import type { JourneyScreen } from './desktop-journey-screen';

const MAXIMUM = '18446744073709';
const NUMBER = '([\\d.]+)';
const ROW = `(\\S+) (\\S+) ${NUMBER} / ${NUMBER} USDC `;
const OPEN = new RegExp(`${ROW}in \\d+ \\w+ Open Close ?`, 'g');
const RETURNED = new RegExp(
  `${ROW}Closed [\\w ]+? Returned ${NUMBER} USDC ?`,
  'g',
);

interface JourneyChannel {
  charged: bigint;
  deposit: bigint;
}
export interface JourneyLedger {
  open: Map<string, JourneyChannel>;
  returned: string[];
  restored: boolean;
}

export const journeyLedger = (): JourneyLedger => ({
  open: new Map(),
  returned: [],
  restored: false,
});

export function chargeLedger(
  ledger: JourneyLedger,
  model: string,
  charge: bigint,
  deposit = JOURNEY_DEPOSIT,
) {
  const { open, returned } = ledger;
  if (!open.has(model))
    ledger.returned = returned.filter((row) => !row.startsWith(`${model} `));
  const channel = open.get(model) ?? { charged: 0n, deposit };
  open.set(model, { ...channel, charged: channel.charged + charge });
}

export function closeLedger(ledger: JourneyLedger, model: string) {
  const channel = ledger.open.get(model);
  if (!channel) return;
  ledger.open.delete(model);
  ledger.returned.push(
    `${openRow(model, channel)}, ${usdcAmount(channel.deposit - channel.charged)} returned`,
  );
}

const openRow = (model: string, { charged, deposit }: JourneyChannel) =>
  `${charged ? model : '—'} ${usdcAmount(charged)} / ${usdcAmount(deposit)}`;

export function journeyRows(text: string) {
  const table =
    /\tAction\n([\s\S]*?)\n(?:Scroll to see|Returned channels|See all channels)/.exec(
      text,
    )?.[1];
  const line = (table ?? '').replace(/[\t\n]+/g, ' ').trim() + ' ';
  const named = ([, , model, used, deposit]: RegExpExecArray) =>
    `${model} ${used} / ${deposit}`;
  return {
    open: [...line.matchAll(OPEN)].map(named).sort(),
    returned: [...line.matchAll(RETURNED)]
      .map((row) => `${named(row)}, ${row[5]} returned`)
      .sort(),
    other: line.replace(RETURNED, '').replace(OPEN, '').trim(),
    line,
  };
}

export function rowsMatch(
  { open, returned, other }: ReturnType<typeof journeyRows>,
  ledger: JourneyLedger,
) {
  const wanted = [...ledger.open].map(([model, channel]) =>
    openRow(model, channel),
  );
  const gone = [...ledger.returned].sort();
  return (
    other === '' &&
    open.join() === wanted.sort().join() &&
    (returned.join() === gone.join() ||
      (ledger.restored && returned.length === 0))
  );
}

const value = (text: string, label: string) =>
  new RegExp(`${label}\\n([^\\n]+)`).exec(text)?.[1] ?? 'absent';

export function journeyBilling(
  screen: JourneyScreen,
  report: JourneyReport,
  network: JourneyNetwork,
) {
  function pendingRows() {
    const opened = Date.now();
    const texts = new Map<string, number>();
    return {
      see(line: string) {
        const text = JOURNEY_TEXT.pending.exec(line)?.[0];
        const quiet = Math.max(opened, network.quietSince());
        if (text) texts.set(text, Math.max(0, Date.now() - quiet));
      },
      judge() {
        for (const [text, ms] of texts) {
          const read = `${(ms / 1_000).toFixed(1)} s`;
          report.note(
            `"${text}" in Channels for ${read} after the chain ended`,
          );
          report.expect(
            `"${text}" in Channels after the chain ended`,
            ms <= JOURNEY_TIMES.pendingMs,
            read,
            `at most ${JOURNEY_TIMES.pendingMs / 1_000} s`,
          );
        }
      },
    };
  }
  async function overview(truth: { available: bigint; held: bigint }) {
    await screen.open('Billing');
    const expected = [
      usdcAmount(truth.available, true),
      usdcAmount(truth.held),
    ].join(' | ');
    let shown = '';
    const met = await screen.until(async () => {
      const text = await screen.text();
      const opening = /channels?, ([\d.]+ more opening)/.exec(text)?.[1];
      shown = [
        value(text, JOURNEY_FIGURES.available),
        value(text, JOURNEY_FIGURES.held),
      ].join(' | ');
      if (opening) shown += ` + ${opening}`;
      return shown === expected;
    }, JOURNEY_TIMES.settleMs);
    report.expect(
      'Billing: Available | In open channels',
      met,
      shown,
      expected,
    );
    return screen.text();
  }
  return {
    async payWithAuto() {
      await screen.open('Billing');
      const changed = await screen.until(async () => {
        await screen.click('Use paid models');
        return screen.until(
          () => screen.has('Unsaved changes'),
          JOURNEY_TIMES.ignoredMs,
        );
      }, JOURNEY_TIMES.findMs);
      await report.capture(screen, 'paid-models');
      if (!changed) throw new Error('Paid models could not be turned on.');
      await screen.click('Save');
      const saved = await screen.until(
        async () => !(await screen.has('Unsaved changes')),
        JOURNEY_TIMES.settleMs,
      );
      await report.capture(screen, 'paid-models-saved');
      if (!saved) throw new Error('Paid models were not turned on.');
    },
    async check(
      name: string,
      truth: { available: bigint; held: bigint },
      charged: bigint,
      ledger: JourneyLedger,
    ) {
      const billing = await overview(truth);
      await report.capture(screen, `${name}-billing`);
      let spent = value(billing, JOURNEY_FIGURES.spent);
      const known = await screen.until(async () => {
        spent = value(await screen.text(), JOURNEY_FIGURES.spent);
        return spent === usdcAmount(charged);
      }, JOURNEY_TIMES.settleMs);
      report.expect('Billing: Spent', known, spent, usdcAmount(charged));
      report.expect(
        'Billing: Paid models, with a paid channel open',
        !ledger.open.size || !billing.includes('Free models only'),
        'Free models only',
        'On',
      );
      await screen.channels();
      const pending = pendingRows();
      let shown = '';
      const met = await screen.until(async () => {
        const rows = journeyRows(await screen.text());
        shown = rows.line;
        pending.see(shown);
        return rowsMatch(rows, ledger);
      }, JOURNEY_TIMES.settleMs);
      pending.judge();
      await report.capture(screen, `${name}-channels`);
      const wanted = [
        ...[...ledger.open].map(([model, channel]) => openRow(model, channel)),
        ...ledger.returned,
      ];
      report.expect(
        'Channels: one row per channel, with what it used and returned',
        met,
        shown.trim() || 'no rows',
        wanted.join(' | ') || 'no rows',
      );
      report.expect(
        'Channels: settings line',
        !(await screen.has(MAXIMUM)),
        `${MAXIMUM}.551615 USDC continue limit`,
        'words, or a real limit',
      );
      await screen.open('Chat');
    },
    async close(model: string) {
      await screen.open('Billing');
      await screen.channels();
      await screen.click(await screen.rowAction(model));
      await screen.click('Close channel', { selector: 'dialog[open] button' });
    },
  };
}
export type JourneyBilling = ReturnType<typeof journeyBilling>;

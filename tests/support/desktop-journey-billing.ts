import { usdcAmount } from './desktop-journey-amount';
import { JOURNEY_FIGURES, JOURNEY_TIMES } from './desktop-journey-constants';
import type { JourneyReport } from './desktop-journey-report';
import type { JourneyScreen } from './desktop-journey-screen';

const MAXIMUM = '18446744073709';
const DEPOSIT = 1_000_000n;
const RETURNED =
  /\S+ \S+ [\d.]+ \/ 1\.00 USDC Closed [\w ]+ Returned [\d.]+ USDC ?/g;

interface JourneyChannel {
  charged: bigint;
  deposit: bigint;
}
export type JourneyLedger = Map<string, JourneyChannel>;

export function chargeLedger(
  ledger: JourneyLedger,
  model: string,
  charge: bigint,
  deposit = DEPOSIT,
) {
  const open = ledger.get(model) ?? { charged: 0n, deposit };
  ledger.set(model, { ...open, charged: open.charged + charge });
}

function rows(text: string) {
  const table = /\tAction\n([\s\S]*?)\n(?:Scroll to see|See all channels)/.exec(
    text,
  )?.[1];
  return (table ?? '')
    .replace(/[\t\n]+/g, ' ')
    .replace(RETURNED, '')
    .trim();
}

const value = (text: string, label: string) =>
  new RegExp(`${label}\\n([^\\n]+)`).exec(text)?.[1] ?? 'absent';

export function journeyBilling(screen: JourneyScreen, report: JourneyReport) {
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
        return !charged || spent === usdcAmount(charged);
      }, JOURNEY_TIMES.settleMs);
      report.expect('Billing: Spent', known, spent, usdcAmount(charged));
      report.expect(
        'Billing: Paid models, with a paid channel open',
        !ledger.size || !billing.includes('Free models only'),
        'Free models only',
        'On',
      );
      await screen.channels();
      const wanted = [...ledger].map(
        ([model, { charged: used, deposit }]) =>
          `${used ? model : '—'} ${usdcAmount(used)} / ${usdcAmount(deposit)} USDC`,
      );
      let shown = '';
      const met = await screen.until(async () => {
        shown = rows(await screen.text());
        return (
          wanted.every((row) => shown.includes(row)) &&
          shown.split(' / ').length - 1 === wanted.length &&
          shown.split('Open Close').length - 1 === wanted.length
        );
      }, JOURNEY_TIMES.settleMs);
      await report.capture(screen, `${name}-channels`);
      report.expect(
        'Channels: one open row per channel',
        met,
        shown || 'no rows',
        wanted.join(' · ') || 'no rows',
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

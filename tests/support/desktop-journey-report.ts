import { writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { modelTitle } from '@gyblos/desktop/model-title';

import { usdcAmount } from './desktop-journey-amount';
import {
  JOURNEY_TIMES,
  type JourneyDifference,
  type JourneyFunding,
  type JourneyState,
} from './desktop-journey-constants';
import { JOURNEY_MODELS, type JourneyNetwork } from './desktop-journey-network';
import type { JourneyScreen } from './desktop-journey-screen';

const PAID: ReadonlySet<string> = new Set(
  Object.values(JOURNEY_MODELS).map(modelTitle),
);

type Truth = Awaited<ReturnType<JourneyNetwork['truth']>>;
interface Span {
  step: string;
  from: number;
  to: number;
  read: string;
  least: number;
  captured: boolean;
}

const load = () => Math.round(loadavg()[0]!);
export async function unservedEvidence(
  network: Pick<JourneyNetwork, 'listed' | 'failureCounts' | 'split'>,
  model: string,
  sent: number,
) {
  const end = Date.now();
  const [listed, counts, timing] = await Promise.all([
    network.listed(model).catch(() => 'unknown'),
    network.failureCounts(model).catch(() => null),
    Promise.resolve()
      .then(() => network.split(sent, end))
      .catch(() => 'unknown'),
  ]);
  return `listed=${listed} run totals=${JSON.stringify(counts)} timing=${timing}`;
}

const shownTruth = ({ total, available, held }: Truth) =>
  [total, available, held].map((value) => usdcAmount(value)).join(' | ');

export function fundingMatches(
  shown: JourneyFunding,
  truth: Truth,
  settledHeld?: bigint,
) {
  return (
    shown.total === truth.total &&
    shown.available === truth.available &&
    shown.held !== null &&
    shown.held + shown.opening === truth.held &&
    (settledHeld === undefined ||
      (shown.opening === 0n && shown.held === settledHeld)) &&
    shown.status === `${usdcAmount(truth.available, true)} USDC`
  );
}

export const missedScreen = (name: string, capture: () => Promise<unknown>) =>
  capture().then(
    () => '',
    (error: unknown) => `no screenshot "${name}": ${String(error)}`,
  );

export function journeyReport(directory: string, network: JourneyNetwork) {
  const differences: JourneyDifference[] = [];
  const steps: {
    step: string;
    ms: number;
    money: string;
    load: number;
  }[] = [];
  const spans = new Map<string, Span>();
  const figures: { at: string; step: string; shown: string; chain: string }[] =
    [];
  const { unknownMs, blankStepMs } = JOURNEY_TIMES;
  const blank = { since: 0, last: 0, longest: 0, total: 0 };
  let step = 'start';
  let captures = 0;
  let sampling = false;
  let samples = 0;
  let sampler: Promise<void> | undefined;
  function add(what: string, read: string, expected: string, at = step) {
    const known = differences.find(
      (item) => item.what === what && item.read === read,
    );
    if (!known) differences.push({ step: at, what, read, expected });
    else if (!known.step.includes(at)) known.step += ` · ${at}`;
  }

  function mark(kind: string, wrong: boolean, read: string, least = 0) {
    const open = spans.get(kind);
    const now = Date.now();
    if (wrong) {
      if (open) open.to = now;
      else
        spans.set(kind, {
          step,
          from: now,
          to: now,
          read,
          least,
          captured: false,
        });
      return;
    }
    spans.delete(kind);
    if (!open || open.to - open.from < open.least) return;
    const seconds = Math.round((open.to - open.from) / 1_000);
    add(`${kind} for ${seconds} s`, open.read, 'never', open.step);
  }
  function countBlank(shown: boolean) {
    const now = Date.now();
    if (!shown) blank.since = 0;
    else {
      if (blank.since) blank.total += now - blank.last;
      blank.since ||= now;
      blank.last = now;
      blank.longest = Math.max(blank.longest, now - blank.since);
    }
  }
  function judgeBlank() {
    const { longest, total } = blank;
    const seconds = (ms: number) => (ms / 1_000).toFixed(1);
    const line = `no figure for ${seconds(longest)} s at most and ${seconds(total)} s in all`;
    process.stdout.write(`# bar: ${line}\n`);
    steps.push({ step: `${step}: ${line}`, ms: 0, money: '', load: load() });
    if (total > blankStepMs)
      add(
        'the bar without its figures during a step',
        `${seconds(total)} s in all`,
        `at most ${seconds(blankStepMs)} s`,
      );
    Object.assign(blank, { since: 0, longest: 0, total: 0 });
  }
  async function sample(screen: JourneyScreen, address: string) {
    const [shown, blankBar, truth, model] = await Promise.all([
      screen.funding(),
      screen.blankBar(),
      network.truth(address),
      screen.model(),
    ]);
    const unknown = blankBar || shown.shown.includes('Unknown');
    countBlank(unknown);
    const chain = shownTruth(truth);
    const last = figures.at(-1);
    if (last?.shown !== shown.shown || last.chain !== chain)
      figures.push({
        at: new Date().toISOString(),
        step,
        shown: shown.shown,
        chain,
      });
    const parts = (shown.available ?? 0n) + (shown.held ?? 0n) + shown.opening;
    const most = parts > (shown.total ?? 0n) ? parts : (shown.total ?? 0n);
    mark(
      'more USDC on screen than exists',
      most > truth.total + 1_000n,
      shown.shown,
    );
    samples++;
    mark('a gray place or "Unknown" money', unknown, shown.shown, unknownMs);
    mark(
      'chosen model without its price',
      PAID.has(model.trim()),
      model,
      unknownMs,
    );
  }
  async function captureSpans(screen: JourneyScreen) {
    for (const [kind, span] of spans) {
      if (span.captured || span.to - span.from < span.least) continue;
      span.captured = true;
      await capture(screen, kind.replaceAll(/[^a-z]+/gi, '-'));
    }
  }
  async function capture(screen: JourneyScreen, name: string) {
    captures++;
    const number = String(captures).padStart(2, '0');
    const missed = await missedScreen(name, () =>
      screen.capture(join(directory, `${number}-${name}.png`)),
    );
    if (!missed) return;
    process.stdout.write(`# screen: ${missed}\n`);
    steps.push({ step: `${step}: ${missed}`, ms: 0, money: '', load: load() });
  }
  return {
    differences,
    capture,
    add,
    note(what: string) {
      steps.push({
        step: `${step}: ${what}`,
        ms: 0,
        money: '',
        load: load(),
      });
    },
    dialogs({ unexpected, windows }: JourneyState) {
      for (const title of unexpected)
        add('a dialog nobody expected', title, 'none');
      if (windows.some(({ visible, focused }) => visible || focused))
        add('the window came to the front', 'visible', 'hidden');
    },
    expect(what: string, met: boolean, read: string, expected: string) {
      if (!met) add(what, read, expected);
      return met;
    },
    watch(screen: JourneyScreen, address: string) {
      sampling = true;
      samples = 0;
      blank.since = 0;
      sampler = (async () => {
        while (sampling) {
          const read = await sample(screen, address).then(
            () => true,
            () => false,
          );
          mark('money that could not be read', !read, 'no reading', unknownMs);
          await captureSpans(screen).catch(() => undefined);
          await delay(JOURNEY_TIMES.sampleMs);
        }
      })();
    },
    async unwatch() {
      sampling = false;
      await sampler;
      for (const kind of [...spans.keys()]) mark(kind, false, '');
      if (!samples)
        add('the watch on the money', 'it read nothing', 'a reading');
    },
    timing(question: string, sent: number, arrived = 0, shown = 0) {
      const after = (at: number) => (at < sent ? 'never' : `${at - sent} ms`);
      const line = `"${question}" reached the seller in ${after(arrived)} and showed its first text in ${after(shown)}`;
      process.stdout.write(`# time: ${line}, machine load ${load()}\n`);
      this.note(line);
      if (arrived < sent) return;
      const split = network.split(sent, arrived);
      process.stdout.write(`# split: ${split}\n`);
      this.note(split);
    },
    route(
      question: string,
      route: {
        asked: string;
        composer: string;
        after: string;
        received: readonly string[];
        shown: string;
      },
    ) {
      const { asked, composer, after, received, shown } = route;
      const line = `"${question}" was for ${asked}; the composer named ${composer} at Enter and ${after} after the answer; the question reached ${received.join(' and ') || 'no seller'}; the chat shows "${shown}"`;
      process.stdout.write(`# model: ${line}\n`);
      this.note(line);
    },
    async bar(screen: JourneyScreen, address: string) {
      await screen.open('Chat');
      const before = await network.truth(address);
      const shown = await screen.funding();
      const after = await network.truth(address);
      const { total } = after;
      const parts =
        (shown.available ?? 0n) + (shown.held ?? 0n) + shown.opening;
      this.expect(
        'after the step, Total is right or absent',
        shown.total === null ||
          shown.total === total ||
          shown.total === before.total,
        shown.shown,
        shownTruth(after),
      );
      this.expect(
        'after the step, no USDC is in two figures',
        parts <= total,
        shown.shown,
        shownTruth(after),
      );
    },
    async money(
      screen: JourneyScreen,
      address: string,
      what: string,
      settledHeld?: bigint,
    ) {
      const began = Date.now();
      let shown = await screen.funding();
      const met = await screen.until(async () => {
        shown = await screen.funding();
        return fundingMatches(shown, await network.truth(address), settledHeld);
      }, JOURNEY_TIMES.settleMs);
      const truth = shownTruth(await network.truth(address));
      steps.push({
        step: `${step}: ${what}`,
        ms: Date.now() - began,
        money: `${shown.shown} / chain ${truth}`,
        load: load(),
      });
      if (!met)
        add(
          `${what}: Total | Available | In open channels`,
          shown.shown,
          settledHeld === undefined
            ? truth
            : `${truth} (${usdcAmount(settledHeld)} open, nothing opening)`,
        );
    },
    async step(
      name: string,
      run: () => Promise<void>,
      screen?: () => JourneyScreen,
    ) {
      step = name;
      const began = Date.now();
      process.stdout.write(`# ${name}\n`);
      try {
        await run();
      } catch (error) {
        add(
          'the step stopped',
          error instanceof Error ? error.message : String(error),
          'it finishes',
        );
        if (screen) await capture(screen(), 'stopped').catch(() => undefined);
      }
      judgeBlank();
      steps.push({
        step: name,
        ms: Date.now() - began,
        money: '',
        load: load(),
      });
    },
    async write() {
      await writeFile(
        join(directory, 'report.json'),
        JSON.stringify(
          { differences, steps, figures, ...network.trace() },
          null,
          2,
        ),
      );
    },
  };
}
export type JourneyReport = ReturnType<typeof journeyReport>;

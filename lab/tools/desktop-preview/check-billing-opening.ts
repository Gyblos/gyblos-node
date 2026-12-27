import type { CHANNEL_VIEW } from '@gyblos/desktop/channel-rows';

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

function installReview(
  scenario: string,
  review: string,
  started: () => boolean,
  finishReview: () => Promise<void>,
) {
  const buyer = window.desktopX402!;
  const run = buyer.run;
  buyer.run = async (input) => {
    const result = await run(input);
    const state = { ...result, canCheckChannels: true as const };
    if (started() && scenario === 'poll-policy' && state.policy)
      return {
        ...state,
        policy: { ...state.policy, policyId: crypto.randomUUID() },
      };
    if (
      !input ||
      typeof input !== 'object' ||
      !('action' in input) ||
      input.action !== review
    )
      return state;
    await finishReview();
    if (scenario === 'null') throw new Error('Unavailable');
    if (scenario === 'error') return { ...state, error: 'Review failed' };
    if (scenario === 'blocked')
      return { ...state, summary: { ...state.summary, blocked: true } };
    if (scenario === 'disconnect') return { ...state, policy: null };
    if (scenario === 'policy' && state.policy)
      return {
        ...state,
        policy: { ...state.policy, policyId: crypto.randomUUID() },
      };
    return state;
  };
}

function installFixture(
  scenario: string,
  review: string,
  states: typeof CHANNEL_VIEW,
  pollMs: number,
) {
  const channels = window.desktopChannels!;
  const list = channels.list;
  const manual = deferred();
  const replacement = deferred();
  let started = false;
  const older = deferred();
  const pending = deferred();
  let lastPoll = 0;
  const polls = new Map<number, () => void>();
  const poll = () => [...polls.values()].forEach((run) => run());
  window.setInterval = new Proxy(window.setInterval, {
    apply(target, receiver, args: unknown[]) {
      const callback = args[0];
      if (args[1] === pollMs && typeof callback === 'function') {
        polls.set(--lastPoll, () => callback());
        return lastPoll;
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  window.clearInterval = new Proxy(window.clearInterval, {
    apply(target, receiver, args: unknown[]) {
      if (typeof args[0] !== 'number' || !polls.delete(args[0]))
        Reflect.apply(target, receiver, args);
    },
  });
  let delayList = false;
  let reviewed = false;
  let reads = 0;
  channels.list = async () => {
    const delayed = delayList;
    delayList = false;
    const manualRead = reviewed && scenario.startsWith('poll-') && !started;
    const open = reviewed && !scenario.startsWith('poll-');
    reads++;
    if (scenario === 'slow-list') await older.promise;
    if (manualRead) {
      started = true;
      await manual.promise;
      if (scenario === 'poll-failure') throw new Error('List failed');
    }
    if (
      !manualRead &&
      started &&
      ['poll-close', 'poll-retry'].includes(scenario)
    )
      await replacement.promise;
    if (delayed) await older.promise;
    const original = await list();
    if (!original) throw new Error('Missing fixture');
    return {
      ...original,
      channels: original.channels.map((row) => ({
        ...row,
        state: open ? states.OPEN : states.OPENING,
        models: [delayed ? 'stale-model' : 'current-model'],
      })),
    };
  };
  installReview(
    scenario,
    review,
    () => started,
    async () => {
      await pending.promise;
      reviewed = true;
    },
  );
  return {
    delay() {
      delayList = true;
      poll();
    },
    ready: () => polls.size > 0,
    reads: () => reads,
    reviewed: () => reviewed,
    manual,
    replacement,
    started: () => started,
    poll,
    pending,
    older,
  };
}

function installSecondRow(retry: boolean, states: typeof CHANNEL_VIEW) {
  const bridge = window.desktopChannels!;
  const list = bridge.list;
  let changed = false;
  bridge.close = async () => {
    changed = true;
    return { outcome: states.CLOSED, refundedAtomic: '1000000' };
  };
  bridge.retry = async () => {
    changed = true;
    return true;
  };
  bridge.list = async () => {
    const updated = changed;
    const original = await list();
    const row = original?.channels[0];
    if (!row) throw new Error('Missing first channel');
    const second = {
      ...row,
      sellerNodeId: 'b'.repeat(row.sellerNodeId.length),
      channelId: 'second',
      state: updated ? states.CLOSED : retry ? states.RETURNING : states.OPEN,
      models: [updated ? 'updated-model' : 'second-model'],
      closedAt: updated ? Date.now() : null,
    };
    return {
      solLamports: '0',
      channels: [
        { ...row, state: updated ? states.OPEN : states.OPENING },
        second,
      ],
    };
  };
}

async function checkSecondRow(
  retry: boolean,
  fixture: ReturnType<typeof installFixture>,
  wait: (condition: () => boolean) => Promise<void>,
) {
  await wait(fixture.started);
  const label = retry ? 'Recover deposit from ' : 'Close channel with ';
  const action = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="' + label + '"]',
  );
  if (!action) throw new Error('Missing second action');
  action.click();
  const confirm = () =>
    Array.from(document.querySelectorAll('button')).find(
      (button) =>
        button.textContent?.trim() === (retry ? 'Try again' : 'Close channel'),
    );
  await wait(() => !!confirm());
  confirm()!.click();
  await wait(() => !!document.querySelector('.toast'));
  fixture.manual.resolve();
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
  const check = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Check status for "]',
  );
  if (!check?.disabled)
    throw new Error('Second check could replace pending notice');
  fixture.replacement.resolve();
  await wait(
    () =>
      document.body.innerText.includes('updated-model') &&
      !document.body.innerText.includes('Checking…'),
  );
  const notices = Array.from(document.querySelectorAll('.toast')).filter(
    (node) => node.textContent?.includes('Channel open.'),
  );
  if (notices.length !== 1) throw new Error('Missing current opening notice');
  const reads = fixture.reads();
  fixture.poll();
  await wait(() => fixture.reads() > reads);
  document.documentElement.dataset.probePassed = 'yes';
}

async function checkManualRead(
  scenario: string,
  fixture: ReturnType<typeof installFixture>,
  wait: (condition: () => boolean) => Promise<void>,
  tab: (id: string) => HTMLElement | null,
) {
  await wait(fixture.started);
  const before = fixture.reads();
  fixture.poll();
  if (scenario === 'poll-cycle') {
    tab('limits')!.click();
    await wait(() => !document.querySelector('.channel-model-cell'));
    tab('channels')!.click();
    await wait(() => !!document.querySelector('.channel-model-cell'));
  }
  if (scenario === 'poll-policy') {
    tab('overview')!.click();
    const refresh = () =>
      document.querySelector<HTMLButtonElement>(
        'section[aria-label="Balance"] button',
      );
    await wait(() => !!refresh());
    const reads = fixture.reads();
    refresh()!.click();
    await wait(() => fixture.reads() > reads);
    tab('channels')!.click();
    await wait(() => !!document.querySelector('.channel-model-cell'));
  }
  fixture.manual.resolve();
  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );
  await wait(() => !document.body.innerText.includes('Checking…'));
  const messages = Array.from(document.querySelectorAll('.toast')).filter(
    (el) =>
      el.textContent?.includes('Check again later') ||
      el.textContent?.includes('Not available yet'),
  );
  if (scenario === 'poll-cycle' || scenario === 'poll-policy') {
    if (messages.length) throw new Error('Obsolete notice');
  } else {
    const expected =
      scenario === 'poll-failure' ? 'Not available yet' : 'Check again later';
    if (messages.length !== 1 || !messages[0]?.textContent?.includes(expected))
      throw new Error('Missing manual result');
    if (fixture.reads() !== before) throw new Error('Overlapping poll');
  }
  const reads = fixture.reads();
  fixture.poll();
  await wait(() => fixture.reads() > reads);
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkBillingOpening(
  ...args: Parameters<typeof installFixture>
) {
  const scenario = args[0];
  const fixture = installFixture(...args);
  const second = scenario === 'poll-close' || scenario === 'poll-retry';
  if (second) installSecondRow(scenario === 'poll-retry', args[2]);
  const pollMs = 40;
  const attempts = 100;
  const pause = () =>
    new Promise((resolve) => window.setTimeout(resolve, pollMs));
  async function wait(condition: () => boolean) {
    for (let i = 0; i < attempts; i++) {
      if (condition()) return;
      await pause();
    }
    throw new Error('Missing state in ' + scenario);
  }
  const billing = () =>
    Array.from(document.querySelectorAll('button')).find(
      (button) =>
        button.textContent?.trim() === 'Billing' ||
        button.getAttribute('aria-label') === 'Billing',
    );
  const tab = (id: string) => document.getElementById('preview-tab-' + id);
  const action = () =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Check status for "]',
    );
  await wait(() => !!billing());
  billing()!.click();
  await wait(() => !!tab('channels'));
  tab('channels')!.click();
  if (scenario === 'slow-list') {
    await wait(() => fixture.ready() && fixture.reads() > 0);
    const reads = fixture.reads();
    fixture.poll();
    fixture.older.resolve();
    await wait(() => !!action());
    if (fixture.reads() !== reads) throw new Error('Poll superseded slow list');
    fixture.poll();
    await wait(() => fixture.reads() > reads);
    document.documentElement.dataset.probePassed = 'yes';
    return;
  }
  await wait(() => !!action() && !action()?.disabled && fixture.ready());
  if (scenario === 'reverse' || scenario === 'cycle') {
    fixture.delay();
  }
  action()!.click();
  await wait(() => action()?.getAttribute('aria-busy') === 'true');
  if (scenario === 'cycle') {
    tab('limits')!.click();
    await wait(() => !action());
    tab('channels')!.click();
    await wait(() => !!action());
  }
  const before = fixture.reads();
  fixture.pending.resolve();
  if (second) return checkSecondRow(scenario === 'poll-retry', fixture, wait);
  if (scenario.startsWith('poll-'))
    return checkManualRead(scenario, fixture, wait, tab);
  await wait(
    () => fixture.reviewed() && !document.body.innerText.includes('Checking…'),
  );
  const success = () => document.body.innerText.includes('Channel open.');
  if (scenario === 'reverse') await wait(success);
  fixture.older.resolve();
  await pause();
  await pause();
  if (document.body.innerText.includes('stale-model'))
    throw new Error('Older list replaced current list');
  if (scenario !== 'reverse' && success())
    throw new Error('Unverified availability');
  if (scenario === 'cycle' && before !== fixture.reads())
    throw new Error('Inactive review read again');
  document.documentElement.dataset.probePassed = 'yes';
}

type Prompt = {
  title: string;
  description: string;
  confirm: string;
  action: string;
};

const maxAttempts = 200;
const pollMs = 25;
const preparationMs = 1500;
const motionMs = 400;
const instantMs = 1;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const wait = async (read: () => boolean, reason: string) => {
  for (let i = 0; i < maxAttempts; i++) {
    if (read()) return;
    await sleep(pollMs);
  }
  throw new Error(reason);
};
const expect = (value: boolean, reason: string) => {
  if (!value) throw new Error(reason);
};
const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (el) =>
      el.textContent?.trim() === label ||
      el.getAttribute('aria-label') === label,
  );
const click = async (label: string) => {
  await wait(
    () => button(label)?.disabled === false,
    'Missing button ' + label,
  );
  button(label)?.click();
};
const passed = () => {
  document.documentElement.dataset.probePassed = 'yes';
};

export async function checkInstallPrompt() {
  const offer = (confirm: string, action: string): Prompt => ({
    title: 'Synthetic ' + action,
    description: 'Synthetic description',
    confirm,
    action,
  });
  let current = offer('Move now', 'move');
  let finish: (done: boolean) => void = () => {};
  const runs: unknown[] = [];
  let dismissed = 0;
  Object.assign(window, {
    desktopInstall: {
      prompt: () => Promise.resolve(current),
      run: (action: unknown) => {
        runs.push(action);
        return new Promise<boolean>((resolve) => {
          finish = resolve;
        });
      },
      dismiss: () => {
        dismissed++;
        return Promise.resolve();
      },
    },
  });
  await wait(() => Boolean(button('Move now')), 'The prompt never opened');
  const move = button('Move now');
  move?.click();
  move?.click();
  await wait(() => button('Not now')?.disabled === true, 'Not now stayed on');
  document
    .querySelector('dialog[open]')
    ?.dispatchEvent(new Event('cancel', { cancelable: true }));
  await sleep(pollMs);
  expect(runs.length === 1, 'The move was submitted twice');
  expect(Boolean(button('Move now')), 'The prompt closed during the move');
  expect(dismissed === 0, 'A pending move was dismissed');
  finish(false);
  await wait(
    () => Boolean(document.querySelector('dialog[open] [role="alert"]')),
    'A refused move showed no failure',
  );
  await click('Move now');
  current = offer('Open now', 'open-installed');
  finish(false);
  await wait(
    () => Boolean(button('Open now')),
    'The prompt was not read again after a refusal',
  );
  await click('Open now');
  finish(true);
  await wait(() => !button('Open now'), 'The prompt stayed after the run');
  expect(dismissed === 1, 'The host was not told about the finished run');
  expect(
    JSON.stringify(runs) === JSON.stringify(['move', 'move', 'open-installed']),
    'The actions did not match the prompts',
  );
  passed();
}

export async function checkInstallNotNow() {
  let dismissed = 0;
  Object.assign(window, {
    desktopInstall: {
      prompt: () =>
        Promise.resolve({
          title: 'Synthetic move',
          description: 'Synthetic description',
          confirm: 'Move now',
          action: 'move',
        }),
      run: () => Promise.resolve(true),
      dismiss: () => {
        dismissed++;
        return Promise.resolve();
      },
    },
  });
  await click('Not now');
  await wait(() => !button('Move now'), 'Not now left the prompt open');
  expect(dismissed === 1, 'The host was not told about Not now');
  passed();
}

export async function checkPayerNotice() {
  let notify: (() => void) | undefined;
  let statusReads = 0;
  const bridge = window.desktopX402;
  if (!bridge) throw new Error('Missing buyer bridge');
  const run = bridge.run;
  window.desktopX402 = {
    ...bridge,
    onPayer: (listener) => {
      notify = listener;
      return () => {};
    },
    run: (input) => {
      if (JSON.stringify(input).includes('"status"')) statusReads++;
      return run(input);
    },
  };
  await wait(
    () => Boolean(notify) && statusReads > 0,
    'The buyer status was never read',
  );
  await sleep(pollMs);
  const before = statusReads;
  notify?.();
  await wait(() => statusReads > before, 'A new payer did not refresh status');
  passed();
}

export async function checkHistorySearch() {
  let reached = 0;
  await click('Search conversations');
  const field = () =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Search conversations"]',
    );
  await wait(() => Boolean(field()), 'The search field never opened');
  window.addEventListener('keydown', () => reached++);
  field()?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await wait(() => !field(), 'Escape left the search open');
  expect(reached === 0, 'Escape also reached the window stop shortcut');
  passed();
}

export async function checkCopyFeedback(works: boolean) {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (value: string) => {
        if (!works) return Promise.reject(new Error('synthetic refusal'));
        copied.push(value);
        return Promise.resolve();
      },
    },
  });
  await click('Billing');
  await click('Copy wallet address');
  const label = works ? 'Copied' : 'Could not copy';
  await wait(
    () =>
      Array.from(document.querySelectorAll('[role="status"]')).some(
        (el) => el.textContent?.trim() === label,
      ),
    'The copy result was not shown',
  );
  expect(copied.length === (works ? 1 : 0), 'The copied text was wrong');
  passed();
}

export async function checkPaidPick(offer: string, idleAtomic?: string) {
  const prepared: string[] = [];
  const bridge = window.desktopFunding;
  if (!bridge) throw new Error('Missing funding bridge');
  window.desktopFunding = {
    ...bridge,
    balance: async (offerId) => {
      const funding = await bridge.balance(offerId);
      return funding && idleAtomic
        ? { ...funding, balanceAtomic: '0', idleAtomic }
        : funding;
    },
    prepareChannel: (offerId) => {
      prepared.push(offerId);
      return Promise.resolve(false);
    },
  };
  const press = async (selector: string) => {
    const found = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find(
        (el) => !el.closest('[inert]') && !el.disabled,
      );
    await wait(() => Boolean(found()), 'Missing ' + selector);
    found()?.click();
  };
  await click('Models');
  await press('.preview-model-head[title="llama-3.2-3b"]');
  await press(`button[aria-label*="${offer}"]`);
  await click('Use this model');
  await wait(
    () => document.body.innerText.includes('Model selected'),
    'The paid model was not selected',
  );
  if (idleAtomic) await sleep(preparationMs);
  else await wait(() => prepared.length > 0, 'No channel was prepared');
  expect(
    prepared.length === (idleAtomic ? 0 : 1),
    'A channel was prepared before the question: ' + prepared.join(),
  );
  passed();
}

export async function checkNetworkSwitch() {
  const selected: string[] = [];
  let finish: (done: boolean) => void = () => {};
  const radios = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Payment network"] [role="radio"]',
      ),
    );
  const bridge = window.desktopNetwork;
  if (!bridge) throw new Error('Missing network bridge');
  const select = (network: string) => {
    selected.push(network);
    return new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  };
  Object.assign(bridge, { select });
  await wait(
    () => radios().length === 2 && radios().every((radio) => !radio.disabled),
    'Missing network switch',
  );
  const current = radios().find(
    (radio) => radio.getAttribute('aria-checked') === 'true',
  );
  const next = radios().find((radio) => radio !== current);
  current?.focus();
  current?.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
  );
  expect(document.activeElement === next, 'The arrow did not move the focus');
  await sleep(pollMs);
  expect(selected.length === 0, 'The arrow switched the network');
  next?.click();
  await wait(
    () => radios().every((radio) => radio.disabled),
    'The switch stayed usable while it was pending',
  );
  expect(selected.length === 1, 'The click did not switch the network');
  finish(false);
  await wait(
    () => radios().every((radio) => !radio.disabled),
    'A refused switch left the control disabled',
  );
  passed();
}

export async function checkMotion(reduced: boolean) {
  const moving = new Set<string>();
  const sample = () => {
    for (const animation of document.getAnimations()) {
      const { duration } = animation.effect?.getComputedTiming() ?? {};
      if (typeof duration !== 'number' || duration <= instantMs) continue;
      const target =
        animation.effect instanceof KeyframeEffect
          ? animation.effect.target
          : null;
      moving.add(target?.className.toString() || 'unnamed');
    }
    requestAnimationFrame(sample);
  };
  await wait(() => Boolean(button('Billing')), 'The app never opened');
  sample();
  for (const label of [
    'Billing',
    'Models',
    'Collapse sidebar',
    'Expand sidebar',
  ]) {
    await click(label);
    await sleep(motionMs);
  }
  const seen = [...moving].join(' | ');
  if (reduced) expect(moving.size === 0, 'Still moving: ' + seen);
  else expect(moving.size > 0, 'Nothing moved without reduced motion');
  passed();
}

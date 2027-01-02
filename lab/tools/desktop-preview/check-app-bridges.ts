type Prompt = {
  title: string;
  description: string;
  confirm: string;
  action: string;
};

const maxAttempts = 200;
const pollMs = 25;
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

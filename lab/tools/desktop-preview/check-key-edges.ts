export async function checkKeyEdges() {
  type Input = { action: string; id?: string };
  type State = {
    snapshot: { keys: { id: string; name: string }[] } | null;
    policyId: string | null;
  };
  type Login = {
    phase: string;
    accountId: string;
    expiresAt: number;
    useUsdc: boolean;
    welcome?: { status: string };
  };
  const host = window as unknown as {
    desktopUsdcApiKeys: { run(input: Input): Promise<State> };
    desktopLogin: {
      send(action: string): void;
      subscribe(listener: (state: Login) => void): () => void;
    };
  };
  const WAIT_MS = 8_000;
  const POLL_MS = 30;
  const MAX_KEYS = 32;
  const SHORT_WINDOW = '560px';
  const CHATS_PX = 160;
  const until = async <T>(find: () => T | null | undefined | false) => {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const found = find();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error('Timed out: ' + find.toString());
  };
  const text = (value: string) =>
    until(() => document.body.textContent?.includes(value));
  const button = (name: string) =>
    until(() =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(
        (item) =>
          !item.disabled &&
          !item.closest('[inert]') &&
          (item.getAttribute('aria-label') ?? item.textContent ?? '')
            .trim()
            .startsWith(name),
      ),
    );
  const press = async (name: string) => (await button(name)).click();
  const submit = async () =>
    (
      await until(() =>
        document.querySelector<HTMLButtonElement>(
          '.key-maker [type=submit]:not(:disabled)',
        ),
      )
    ).click();
  const reopen = async () => {
    await press('Ways to use');
    await until(() => document.querySelector('.ways'));
    await press('API keys');
  };

  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: () => Promise.resolve() },
  });
  const listeners = new Set<(state: Login) => void>();
  let welcome = 'eligible';
  let asked = 0;
  const publish = (state: Pick<Login, 'welcome'>) => {
    for (const listener of listeners)
      listener({
        phase: 'active',
        accountId: '1',
        expiresAt: Date.now() + WAIT_MS,
        useUsdc: true,
        ...state,
      });
  };
  const announce = () => publish({ welcome: { status: welcome } });
  host.desktopLogin = {
    ...host.desktopLogin,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send(action) {
      if (action === 'credit-status') asked++;
      if (action === 'credit-claim') welcome = 'unavailable';
      setTimeout(announce);
    },
  };

  const run = host.desktopUsdcApiKeys.run.bind(host.desktopUsdcApiKeys);
  const finished: (string | undefined)[] = [];
  let release: (() => void) | undefined;
  let hold = false;
  let change: ((state: State) => State) | undefined;
  host.desktopUsdcApiKeys.run = async (input) => {
    if (input.action === 'finish-create') finished.push(input.id);
    const state = await run(input);
    if (hold && input.action === 'create')
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return change ? change(state) : state;
  };

  await press('View offer');
  await press('Claim');
  await text('Your credit can’t be checked right now.');

  const renewed = () => {
    const before = asked;
    publish({});
    return asked - before;
  };
  if (renewed() !== 1)
    throw new Error('API keys does not ask for the credit after a renewal');
  await press('Ways to use');
  const ways = await until(() => document.querySelector('.ways'));
  const shown = ways.textContent ?? '';
  if (/web page|coming soon|read your prompts/i.test(shown))
    throw new Error('Ways to use shows more than the ways that exist');
  if (ways.querySelectorAll('.ways-options button').length !== 2)
    throw new Error('Ways to use does not list the app and the CLI');
  if (renewed() !== 0)
    throw new Error('A screen without the credit asks for it after a renewal');
  await press('Chat');
  const chats = await until(() => document.querySelector('.side-chats'));
  const frame = document.querySelector<HTMLElement>('.app.desktop-frame');
  if (!frame) throw new Error('No app frame');
  frame.style.setProperty('height', SHORT_WINDOW, 'important');
  frame.style.setProperty('min-height', '0', 'important');
  if (frame.getBoundingClientRect().height > parseInt(SHORT_WINDOW))
    throw new Error('The test window is not short');
  const foot = document.querySelector('.side-foot')?.getBoundingClientRect();
  const room = chats.getBoundingClientRect();
  if (!foot || room.height < CHATS_PX || room.bottom > foot.top)
    throw new Error('A short window leaves no room for the saved chats');
  frame.removeAttribute('style');
  await press('API keys');

  hold = true;
  await submit();
  await until(() => release);
  await press('Ways to use');
  await until(() => document.querySelector('.ways'));
  release?.();
  await until(() => finished.length);
  hold = false;
  const current = await run({ action: 'status' });
  if (finished[0] !== current.snapshot?.keys[0]?.id)
    throw new Error('Leaving during creation keeps the key copyable');

  await press('API keys');
  await press('Create API key');
  await submit();
  await press('Done');
  const newest = (await run({ action: 'status' })).snapshot?.keys.at(-1);
  await press('Connect agents');
  const chosen = await until(() =>
    document.querySelector('.preview-guide-key-trigger'),
  );
  if (!newest || chosen.textContent?.trim() !== newest.name)
    throw new Error('Connect agents does not start with the newest key');

  await press('API keys');
  await press('Create API key');
  await submit();
  await button('Copy API key');
  const before = finished.length;
  const restarted = (id: string | null) => id && id.replace(/.$/, '0');
  change = (state) => ({ ...state, policyId: restarted(state.policyId) });
  await press('Copy API key');
  await button('Copied');
  if (finished.length !== before)
    throw new Error('A buyer restart ends the copy step');
  change = (state) => ({
    ...state,
    snapshot: state.snapshot && { ...state.snapshot, keys: [] },
    policyId: restarted(state.policyId),
    copyable: [],
  });
  await press('Copied');
  await until(() => document.querySelector('.key-maker [type=submit]'));
  change = undefined;
  await reopen();

  change = (state) => {
    const first = state.snapshot?.keys[0];
    if (!state.snapshot || !first) return state;
    return {
      ...state,
      copyable: [],
      snapshot: {
        ...state.snapshot,
        keys: Array.from({ length: MAX_KEYS }, (_, index) => ({
          ...first,
          id: first.id.replace(/..$/, String(index).padStart(2, '0')),
          name: 'Key ' + index,
        })),
      },
    };
  };
  await reopen();
  await text(`You have ${MAX_KEYS} API keys, the maximum`);

  change = () => ({
    snapshot: null,
    policyId: null,
    url: null,
    model: null,
    copyable: [],
    error: 'Synthetic ledger error',
    keyFileUnsaved: false,
  });
  await reopen();
  await text('Synthetic ledger error');
  document.documentElement.dataset.probePassed = 'key-edges';
}

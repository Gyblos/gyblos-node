type Act = (action: () => void | Promise<void>) => PromiseLike<void>;
type Mount = (node: Element) => () => void;

async function scenario(
  act: Act,
  mount: Mount,
  enabled: boolean,
  local = false,
) {
  let signal: AbortSignal | null | undefined;
  let respond: ((reply: Response) => void) | undefined;
  let channel: BroadcastChannel | undefined;
  let sent = false;
  const BrowserChannel = window.BroadcastChannel;
  window.BroadcastChannel = class extends BrowserChannel {
    constructor(name: string) {
      super(name);
      channel ??= this;
    }
    override postMessage(data: unknown) {
      sent = data === false;
      if (this !== channel)
        queueMicrotask(() =>
          channel?.dispatchEvent(new MessageEvent('message', { data })),
        );
    }
  };
  const result = (state: boolean) =>
    Response.json({ enabled: state, account: state, allowed: true });
  window.fetch = async (_url, init) => {
    if (init?.method === 'GET') return result(enabled);
    signal = init?.signal;
    return new Promise<Response>((resolve) => {
      respond = resolve;
    });
  };
  const element = document.getElementById('root');
  if (!element) throw new Error('Missing root');
  let unmount: (() => void) | undefined;
  await act(() => {
    unmount = mount(element);
  });
  const box = () => element.querySelector<HTMLElement>('[role="checkbox"]');
  const original = box()?.getAttribute('aria-checked');
  if (!enabled || local) await act(() => box()?.click());
  if (!channel || (!enabled && !respond))
    throw new Error('Missing pending choice or listener');
  if (!local)
    await act(() => {
      channel?.dispatchEvent(new MessageEvent('message', { data: false }));
    });
  await act(() => {
    respond?.(result(!local));
  });
  const current = box()?.getAttribute('aria-checked');
  const unknown = box() === null;
  const reload = element
    .querySelector('[role="status"]')
    ?.textContent?.includes('Reload');
  await act(() => unmount?.());
  window.BroadcastChannel = BrowserChannel;
  return local
    ? { original, current, sent }
    : { original, unknown, reload, aborted: signal?.aborted };
}

async function clickScope(
  act: Act,
  mount: Mount,
  account: boolean,
  revision?: string,
) {
  const node = document.getElementById('root');
  if (!node) throw Error();
  let unmount: (() => void) | undefined;
  let body: unknown;
  window.fetch = async (_url, init) => {
    if (init?.method === 'GET')
      return Response.json({
        enabled: false,
        account,
        allowed: true,
        revision,
      });
    if (typeof init?.body === 'string') body = JSON.parse(init.body);
    return Response.json(
      { error: { code: 'consent_changed' } },
      { status: 409 },
    );
  };
  await act(() => {
    unmount = mount(node);
  });
  const click = account
    ? [...node.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Also share'),
      )
    : node.querySelector<HTMLElement>('[role="checkbox"]');
  await act(() => click?.click());
  const reload = !!node
    .querySelector('[role="status"]')
    ?.textContent?.includes('Reload');
  await act(() => unmount?.());
  return { body, reload };
}

async function privateBrowser(act: Act, mount: Mount) {
  const node = document.getElementById('root');
  if (!node) throw Error();
  let unmount: (() => void) | undefined;
  let writes = 0;
  window.fetch = async (_url, init) => {
    if (init?.method !== 'GET') writes++;
    return Response.json({ enabled: false, allowed: true, account: false });
  };
  await act(() => {
    unmount = mount(node);
  });
  const toggle = node.querySelector<HTMLElement>('[role="checkbox"]');
  const notice = node.textContent?.includes('browser blocks optional activity');
  const disabled = toggle?.matches(':disabled, [aria-disabled="true"]');
  await act(() => toggle?.click());
  await act(() => unmount?.());
  return { notice, disabled, writes };
}

function preference(blocked: boolean) {
  Object.defineProperty(navigator, 'globalPrivacyControl', {
    configurable: true,
    value: blocked,
  });
}

export async function run(act: Act, mount: Mount) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const record = document.createElement('script');
  record.id = 'consent-probe';
  record.type = 'application/json';
  try {
    preference(true);
    const blocked = await privateBrowser(act, mount);
    const withdraw = await scenario(act, mount, true, true);
    preference(false);
    record.textContent = JSON.stringify([
      blocked,
      withdraw,
      await scenario(act, mount, true),
      await scenario(act, mount, false),
      await scenario(act, mount, true, true),
      await clickScope(act, mount, false),
      await clickScope(act, mount, true, 'membership-version'),
      await clickScope(act, mount, true),
    ]);
  } catch {
    record.textContent = 'null';
  }
  document.getElementById('root')?.appendChild(record);
  document.documentElement.dataset.probePassed = 'done';
}

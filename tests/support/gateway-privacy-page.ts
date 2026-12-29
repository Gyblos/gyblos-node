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

export async function run(act: Act, mount: Mount) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const record = document.createElement('script');
  record.id = 'consent-probe';
  record.type = 'application/json';
  try {
    record.textContent = JSON.stringify([
      await scenario(act, mount, true),
      await scenario(act, mount, false),
      await scenario(act, mount, true, true),
    ]);
  } catch {
    record.textContent = 'null';
  }
  document.body.appendChild(record);
  document.documentElement.dataset.probePassed = 'done';
}

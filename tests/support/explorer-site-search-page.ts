import { SEARCH } from '@gyblos/explorer/constants';
import type { SearchGroup } from '@gyblos/explorer/search';

type Act = (action: () => void | Promise<void>) => PromiseLike<void>;

interface Pending {
  query: string | null;
  signal: AbortSignal | null | undefined;
  resolve: (response: Response) => void;
}

function required<ElementType extends Element>(selector: string) {
  const field = document.querySelector<ElementType>(selector);
  if (!field) throw new Error('Missing element: ' + selector);
  return field;
}

function type(query: string) {
  const input = required<HTMLInputElement>('[role="dialog"] input');
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set?.call(input, query);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function links() {
  return Array.from(
    required('[role="dialog"]').querySelectorAll('[role="option"][href]'),
    (item) => item.getAttribute('href'),
  );
}

const resultsText = () =>
  required('[aria-label="Results"]').textContent?.trim();

function response(title?: string) {
  const groups: SearchGroup[] = title
    ? [
        {
          title: 'Addresses',
          items: [
            {
              title,
              href: '/' + title,
              detail: '',
              code: false,
              mark: { type: 'address' },
            },
          ],
        },
      ]
    : [];
  return { groups, complete: true };
}

async function scenario(act: Act, mount: () => void) {
  const requests: Pending[] = [];
  window.fetch = (url, options) =>
    new Promise((resolve) => {
      const query = new URL(String(url), location.href).searchParams.get(
        SEARCH.param,
      );
      requests.push({ query, signal: options?.signal, resolve });
    });
  const requested = async (query: string) => {
    const deadline = Date.now() + 2000;
    while (!requests.length && Date.now() < deadline)
      await new Promise(requestAnimationFrame);
    const request = requests.shift();
    if (!request || request.query !== query)
      throw new Error('Expected request for ' + JSON.stringify(query));
    return request;
  };
  const resolve = (request: Pending, title?: string) =>
    act(async () => request.resolve(Response.json(response(title))));
  const open = () => window.dispatchEvent(new Event(SEARCH.openEvent));

  await act(mount);
  await act(() => {
    open();
  });
  await resolve(await requested(''), 'initial');
  const initial = links();
  await act(() => required<HTMLButtonElement>('[aria-label="Close"]').click());
  await act(() => {
    open();
  });
  const reopenedRequest = await requested('');
  const reopened = links();
  await resolve(reopenedRequest, 'fresh');
  const fresh = links();

  void act(() => type('superseded'));
  const debouncing = links();
  const superseded = await requested('superseded');
  const inFlight = links();
  let finishBody: (() => void) | undefined;
  const lateResponse = new Response();
  lateResponse.json = () =>
    new Promise((done) => {
      finishBody = () => done(response('superseded'));
    });
  await act(async () => superseded.resolve(lateResponse));
  if (!finishBody) throw new Error('The earlier response body was not read');

  await act(() => type('current'));
  const aborted = superseded.signal?.aborted;
  await resolve(await requested('current'), 'current');
  const current = links();
  await act(async () => finishBody?.());
  const late = links();

  await act(() => type('empty'));
  await resolve(await requested('empty'));
  const empty = resultsText();
  await act(() => type('unavailable'));
  const unavailableRequest = await requested('unavailable');
  await act(async () =>
    unavailableRequest.resolve(new Response(null, { status: 503 })),
  );
  return {
    initial,
    reopened,
    fresh,
    debouncing,
    inFlight,
    current,
    late,
    aborted,
    empty,
    unavailable: resultsText(),
  };
}

export async function run(act: Act, mount: (element: Element) => void) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const output = document.createElement('script');
  output.type = 'application/json';
  output.id = 'search-probe';
  try {
    output.textContent = JSON.stringify(
      await scenario(act, () => mount(required('#root'))),
    );
  } catch (error) {
    output.textContent = JSON.stringify({ error: String(error) });
  }
  document.body.append(output);
  document.documentElement.dataset.probePassed = 'done';
}

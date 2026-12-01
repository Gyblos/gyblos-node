export async function checkViewTransition() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    throw new Error('Unexpected reduced-motion test environment');
  const maxAttempts = 100;
  const pollMs = 50;
  const selector = 'button[aria-label="Models"]';
  const live = () =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
      (candidate) =>
        !candidate.closest('[inert]') &&
        candidate.getBoundingClientRect().width,
    );
  const routed = () => live()?.getAttribute('aria-current') === 'page';
  const target = async () => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const element = live();
      if (element) return element;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error('Missing ' + selector);
  };
  const native = Document.prototype.startViewTransition;
  if (typeof native !== 'function')
    throw new Error('Missing native view transition');
  const transitions: ViewTransition[] = [];
  const routes: boolean[] = [];
  Object.defineProperty(document, 'startViewTransition', {
    value(update?: Parameters<typeof native>[0]) {
      if (typeof update !== 'function')
        throw new Error('Missing view transition update');
      const transition = native.call(document, () => {
        routes.push(routed());
        const result: unknown = update();
        routes.push(routed());
        return result;
      });
      transition.skipTransition();
      transitions.push(transition);
      return transition;
    },
  });
  const rail = await target();
  if (routed()) throw new Error('Route already selected');
  rail.click();
  const [transition] = transitions;
  if (!transition || transitions.length !== 1)
    throw new Error('Native transition calls: ' + transitions.length);
  document.documentElement.dataset.layoutPassed = 'awaiting update';
  await transition.updateCallbackDone;
  if (routes.join() !== 'false,true')
    throw new Error('Route outside the transition update: ' + routes.join());
  if (!routed()) throw new Error('Route did not change');
  document.documentElement.dataset.layoutPassed = 'awaiting finish';
  await transition.finished;
  if (transitions.length !== 1)
    throw new Error('Native transition calls: ' + transitions.length);
  document.documentElement.dataset.layoutPassed = 'verified';
}

export async function checkViewTransition() {
  const maxAttempts = 100;
  const pollMs = 50;
  const selector = 'button[aria-label="Models"]';
  const target = async () => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const element = Array.from(
        document.querySelectorAll<HTMLElement>(selector),
      ).find(
        (candidate) =>
          !candidate.closest('[inert]') &&
          candidate.getBoundingClientRect().width,
      );
      if (element) return element;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error('Missing ' + selector);
  };
  const native = Document.prototype.startViewTransition;
  if (typeof native !== 'function')
    throw new Error('Missing native view transition');
  const transitions: ViewTransition[] = [];
  Object.defineProperty(document, 'startViewTransition', {
    value(update?: Parameters<typeof native>[0]) {
      const transition = native.call(document, update);
      transition.skipTransition();
      transitions.push(transition);
      return transition;
    },
  });
  const rail = await target();
  if (rail.getAttribute('aria-current') === 'page')
    throw new Error('Route already selected');
  rail.click();
  const [transition] = transitions;
  if (!transition || transitions.length !== 1)
    throw new Error('Native transition calls: ' + transitions.length);
  if (rail.getAttribute('aria-current') === 'page')
    throw new Error('Route changed outside the transition update');
  document.documentElement.dataset.layoutPassed = 'awaiting update';
  await transition.updateCallbackDone;
  if (rail.getAttribute('aria-current') !== 'page')
    throw new Error('Route did not change');
  await transition.finished;
  if (transitions.length !== 1)
    throw new Error('Native transition calls: ' + transitions.length);
  document.documentElement.dataset.layoutPassed = 'verified';
}

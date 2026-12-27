const ATTEMPTS = 100;
const POLL_MS = 50;

async function wait(find: () => HTMLElement | undefined) {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error('Missing element');
}

export async function checkBillingText(expected: readonly string[]) {
  const billing = await wait(
    () =>
      document.querySelector<HTMLElement>('nav [aria-label="Billing"]') ??
      undefined,
  );
  billing.click();
  await wait(() =>
    expected.every((line) => document.body.innerText.includes(line))
      ? document.body
      : undefined,
  );
  document.documentElement.dataset.probePassed = 'billing';
}

export async function checkChannelsAction() {
  const button = await wait(() =>
    Array.from(document.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === 'Check channels',
    ),
  );
  button.click();
  await wait(
    () =>
      document.querySelector<HTMLElement>(
        '#preview-tab-channels[aria-selected="true"]',
      ) ?? undefined,
  );
  document.documentElement.dataset.probePassed = 'channels';
}

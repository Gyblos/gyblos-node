export async function checkFirstKey() {
  const WAIT_MS = 8_000;
  const POLL_MS = 30;
  const until = async <T>(find: () => T | null | undefined | false) => {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const found = find();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error('Timed out: ' + find.toString());
  };
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) =>
        item.textContent?.trim().startsWith(name) && !item.closest('[inert]'),
    );
  const check = (passed: boolean, message: string) => {
    if (!passed) throw new Error(message);
  };
  const submit = () =>
    document.querySelector<HTMLButtonElement>('.key-maker [type=submit]');
  await until(() => document.querySelector('.key-maker'));
  check(
    document
      .querySelector('.side-nav [aria-current="page"]')
      ?.getAttribute('aria-label') === 'API keys',
    'The app does not open on API keys',
  );
  (
    await until(() =>
      [...document.querySelectorAll<HTMLElement>('.key-maker label')].find(
        (item) => item.textContent?.trim() === 'OpenCode',
      ),
    )
  ).click();
  const limit = await until(() =>
    document.querySelector<HTMLInputElement>(
      '[aria-label="Other limit, in USDC"]',
    ),
  );
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(limit, value);
    limit.dispatchEvent(new Event('input', { bubbles: true }));
  };
  type('x');
  await until(() => submit()?.disabled);
  type('2.5');
  await until(() => submit() && !submit()?.disabled);
  submit()?.click();
  await until(() => button('Copy API key'));
  await until(
    () => document.activeElement?.textContent?.trim() === 'Your key is ready',
  );
  const page = document.body.textContent ?? '';
  check(page.includes('Up to 2.5 USDC'), 'The chosen limit is not shown');
  check(!/gyb_[A-Za-z0-9_-]{43}/.test(page), 'The full key is on screen');
  (await until(() => button('Connect OpenCode'))).click();
  await until(() => document.body.textContent?.includes('0 / 2.5 USDC used'));
  document.documentElement.dataset.probePassed = 'first-key';
}

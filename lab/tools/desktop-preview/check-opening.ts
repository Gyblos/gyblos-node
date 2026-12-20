export async function checkOpening(outcome: string) {
  const attempts = 100;
  const pollMs = 50;
  const find = () =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Check status for 4f2d…9a7c"]',
    );
  const wait = async (condition: () => boolean, message: string) => {
    for (let i = 0; i < attempts; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(message);
  };
  await wait(() => !!find(), 'Missing Check status');
  const button = find();
  const row = button?.closest('tr');
  if (
    !button ||
    !row ||
    document.querySelectorAll('button[aria-label^="Check status for "]')
      .length !== 1
  )
    throw new Error('Expected one opening action');
  const region = button.closest('.ui-table-region');
  await document.fonts.ready;
  if (
    !region ||
    button.getBoundingClientRect().right > region.getBoundingClientRect().right
  )
    throw new Error('Opening action clipped');
  button.focus();
  button.click();
  await wait(
    () => button.disabled && button.textContent?.includes('Checking') === true,
    'Missing busy state',
  );
  const expected =
    outcome === 'unknown'
      ? 'Opening'
      : outcome === 'open'
        ? 'Open'
        : 'Returned 1.00 USDC';
  await wait(
    () => (outcome === 'unknown' ? !!find() && !button.disabled : !find()),
    'Missing completed check',
  );
  if (!row.textContent?.includes(expected))
    throw new Error('Unexpected opening state');
  if (
    outcome === 'unknown' &&
    !document.body.textContent?.includes('Check again')
  )
    throw new Error('Missing retry message');
  document.documentElement.dataset.probePassed = 'yes';
}

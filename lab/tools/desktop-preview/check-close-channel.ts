export async function checkCloseChannel(
  seller: string,
  settled: string,
  toast: string,
) {
  const maxAttempts = 120;
  const pollMs = 50;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) =>
        !el.disabled &&
        (el.getAttribute('aria-label') ?? el.textContent?.trim()) === label,
    );
  const text = () => document.body.textContent ?? '';
  await wait(() => !!button('Close channel with ' + seller), 'Missing Close');
  button('Close channel with ' + seller)?.click();
  await wait(() => !!button('Close channel'), 'Missing confirm dialog');
  button('Close channel')?.click();
  await wait(() => text().includes('Closing…'), 'Missing Closing state');
  await wait(() => text().includes(settled), 'Missing final state');
  await wait(() => text().includes(toast), 'Missing toast');
  if (button('Close channel with ' + seller))
    throw new Error('Close still offered');
  document.documentElement.dataset.probePassed = 'yes';
}

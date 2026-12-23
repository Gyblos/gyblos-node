export async function checkQuickActions() {
  const maxAttempts = 100;
  const pollMs = 40;
  const settleMs = 100;
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  let open = false;
  for (let attempt = 0; attempt < maxAttempts && !open; attempt++) {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', metaKey: true }),
    );
    await wait(pollMs);
    open = !!document.querySelector('dialog[open]');
  }
  if (!open) throw new Error('Quick actions did not open');
  await wait(settleMs);
  const active = document.activeElement;
  if (active?.getAttribute('aria-label') !== 'Search quick actions')
    throw new Error(
      'Quick actions opened with the focus on ' + active?.tagName,
    );
  document.documentElement.dataset.probePassed = 'yes';
}

async function checkWelcome() {
  const deadlineMs = 10000;
  const pollMs = 25;
  const days = 30;

  const dayMs = 86400000;
  const state = new URLSearchParams(location.search).get('welcome');
  const find = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === label,
    );
  async function waitFor(ready: () => unknown, label: string) {
    const end = performance.now() + deadlineMs;
    while (!ready()) {
      if (performance.now() > end) throw new Error('Missing ' + label);
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
  const row = () => document.querySelector('[aria-label="Welcome credit"]');
  if (new URLSearchParams(location.search).has('desktop')) {
    const billing = () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Billing"]');
    await waitFor(billing, 'Billing');
    billing()?.click();
  }
  await waitFor(row, 'welcome credit');
  if (state === 'eligible') {
    if (row()?.querySelector('time')) throw new Error('Already claimed');
    find('View offer')?.click();
    await waitFor(() => find('Claim'), 'Claim');
    function checkPairs() {
      const expected = new Map([
        [
          'Qwen3.8 Flash',
          '3b3974a0d8eb07ef032b4b97f2b50ca3e7860e4bb8fc85270cfb0fbf848c19c9',
        ],
        [
          'DeepSeek V4.1 Flash 1214',
          '0829784ed818ce2874460881e32bfb05ef70e2245c08229b36c66a6f05e76b7f',
        ],
        [
          'Qwen4 35B A3B',
          '7eb0d7b64e283fd12c9bdbb50ddfba0a525d1405cb26d1cdaefab8ee3f897503',
        ],
        [
          'Kimi K2.7 Code',
          '2392def8abc49f6b5eab05991d6f25cd978b1c0dc39b4645631611a7e8299dfe',
        ],
        [
          'GLM 5.4',
          '2392def8abc49f6b5eab05991d6f25cd978b1c0dc39b4645631611a7e8299dfe',
        ],
        [
          'DeepSeek V4 Pro 0813',
          '2392def8abc49f6b5eab05991d6f25cd978b1c0dc39b4645631611a7e8299dfe',
        ],
      ]);
      const rows = Array.from(
        document.querySelectorAll(
          '[aria-label="Included models"] [role="listitem"]',
        ),
      );
      if (rows.length !== expected.size) throw new Error('Missing models');
      for (const item of rows) {
        const details = item.querySelector('details');
        const visible = (element: Element | null | undefined) =>
          element?.checkVisibility({
            visibilityProperty: true,
            opacityProperty: true,
          });
        const model = item.querySelector('strong')?.textContent ?? '';
        const id = expected.get(model);
        if (!id) throw new Error('Wrong seller node for ' + model);
        expected.delete(model);
        const link = item.querySelector('a');
        if (
          details ||
          !link ||
          !visible(link) ||
          link.href !==
            'https://explorer.gyblos.com/sellers/' + id + '?network=mainnet'
        )
          throw new Error('Missing direct Explorer link for ' + model);
        const opened: string[] = [];
        const original = window.open;
        window.open = (url) => {
          opened.push(String(url));
          return null;
        };
        try {
          link.click();
          if (opened.length !== 1 || opened[0] !== link.href)
            throw new Error('Wrong Explorer destination for ' + model);
        } finally {
          window.open = original;
        }
        const prefixLength = 8;
        if (
          !link.textContent?.includes(
            id.slice(0, prefixLength) + '…' + id.slice(-prefixLength),
          )
        )
          throw new Error('Wrong node preview');
      }
      if (
        !document.querySelector('dialog')?.textContent?.includes('Other nodes')
      )
        throw new Error('Missing node restriction');
    }
    checkPairs();
    if (new URLSearchParams(location.search).has('closeOffer')) {
      window.dispatchEvent(new Event('preview-full'));
      await waitFor(() => row()?.textContent?.includes('All 100'), 'full');
      await waitFor(() => !find('Claim'), 'offer to close');
      document.documentElement.dataset.probePassed = 'true';
      return;
    }
    find('Cancel')?.click();
    await waitFor(() => !find('Claim'), 'dismissal');
    if (row()?.querySelector('time')) throw new Error('Cancel granted credit');
    find('View offer')?.click();
    await waitFor(() => find('Claim'), 'Claim after cancel');
    const start = Date.now();
    find('Claim')?.click();
    await waitFor(() => row()?.querySelector('time'), 'expiry');
    if (!row()?.textContent?.includes('$5.00 left'))
      throw new Error('Wrong claimed balance');
    const expiry = Date.parse(row()?.querySelector('time')?.dateTime ?? '');
    const claimed = expiry - days * dayMs;
    if (!(claimed >= start && claimed <= Date.now()))
      throw new Error('Wrong claim window');
    await waitFor(() => !find('Claim'), 'offer closed');
    find('View nodes')?.click();
    await waitFor(() => find('Done'), 'claimed node list');
    checkPairs();
    if (find('Claim')) throw new Error('Duplicate claim');
    find('Done')?.click();
    await waitFor(() => !find('Done'), 'details closed');
    find('Channels')?.click();
    await waitFor(() => !row(), 'channels');
    find('Overview')?.click();
    await waitFor(
      () =>
        row()?.querySelector('time')?.dateTime ===
        new Date(expiry).toISOString(),
      'original expiry',
    );
  }
  if (
    state === 'unavailable' &&
    !row()?.textContent?.includes('can’t be checked')
  )
    throw new Error('Missing unavailable notice');
  if (state === 'spent' || state === 'expired' || state === 'unavailable') {
    if (!find('Switch to USDC…')) throw new Error('Missing wallet choice');
    find('Switch to USDC…')?.click();
    await waitFor(() => find('Use USDC'), 'wallet confirmation');
    find('Cancel')?.click();
    await waitFor(() => !find('Use USDC'), 'cancel wallet confirmation');
    find('Switch to USDC…')?.click();
    await waitFor(() => find('Use USDC'), 'confirm again');
    find('Use USDC')?.click();
    await waitFor(
      () => row()?.textContent?.includes('Using USDC'),
      'wallet mode',
    );
  }
  if (find('View offer') || row()?.textContent?.includes('Claim'))
    throw new Error('Unexpected offer');
  document.documentElement.dataset.probePassed = 'true';
}

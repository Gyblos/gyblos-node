export async function checkComposerFunding(scenario: string) {
  const maxAttempts = 200;
  const pollMs = 40;
  const toggleSettleMs = 300;
  async function waitFor<T>(
    read: () => T | null | undefined | false,
    reason: string,
  ): Promise<T> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  }
  const bar = () => document.querySelector<HTMLElement>('.pk-composer-tab');
  const barText = () => bar()?.textContent ?? '';
  const figure = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>('.pk-composer-tab .pk-tab-item'),
    ).find((el) => el.textContent.includes(label));
  const value = (label: string) =>
    figure(label)?.querySelector('[data-value]')?.textContent?.trim() ?? null;
  const shownValue = (label: string) =>
    waitFor(() => value(label), label + ' never settles');

  await waitFor(() => bar() && barText().includes('USDC'), 'No composer bar');
  if (/Testnet|Mainnet/.test(barText()))
    throw new Error('The composer repeats the network');

  if (scenario === 'known') {
    for (const label of [
      'Total · USDC',
      'Available · USDC',
      'In open channels · USDC',
    ])
      if (!figure(label)) throw new Error('The composer lacks ' + label);
    await waitFor(
      () => (value('In open channels · USDC') ?? 'Unknown') !== 'Unknown',
      'The composer keeps open channels Unknown',
    );
    if (value('Available · USDC') !== '2.00')
      throw new Error('Available is not 2.00: ' + value('Available · USDC'));
    if (value('In open channels · USDC') !== '1.00')
      throw new Error(
        'In open channels is not 1.00: ' + value('In open channels · USDC'),
      );
    const total = await shownValue('Total · USDC');
    if (total !== '3.00') throw new Error('Total is not 3.00: ' + total);
    if (barText().includes('Unknown'))
      throw new Error('Known figures show Unknown');
    if (barText().includes('No limit') || barText().includes('Chat limit'))
      throw new Error('No cap still shows a limit item');
  } else if (scenario === 'limit') {
    await waitFor(
      () => barText().includes('% of limit'),
      'A set cap shows no limit item',
    );
    if (barText().includes('Review payment'))
      throw new Error('A cap with room left shows Review payment');
  } else if (scenario === 'blocked') {
    await waitFor(
      () => barText().includes('Review payment'),
      'A used-up cap does not show Review payment',
    );
    if (barText().includes('% of limit'))
      throw new Error('A used-up cap still shows the percentage');
  } else if (scenario === 'unknown') {
    for (const label of [
      'Total · USDC',
      'Available · USDC',
      'In open channels · USDC',
    ]) {
      if ((await shownValue(label)) !== 'Unknown')
        throw new Error(label + ' is not shown as Unknown');
    }
    if (/\b0\.00\b/.test(barText()))
      throw new Error('An unknown part is shown as 0');
  } else if (scenario === 'observation') {
    const funding = window.desktopFunding;
    if (!funding) throw new Error('Missing funding bridge');
    const read = funding.balance;
    const settled = await read();
    if (!settled) throw new Error('Missing funding observation');
    funding.balance = async () => ({ ...settled, balanceAtomic: '3500000' });
    document.querySelector<HTMLElement>('.ui-model-trigger')?.click();
    await waitFor(
      () => value('Available · USDC') === '3.50',
      'The composer ignores a refreshed buyer balance',
    );
    const total = await shownValue('Total · USDC');
    if (total !== '4.50') throw new Error('Total is not 4.50: ' + total);
    funding.balance = read;
    document.querySelector<HTMLElement>('.ui-model-trigger')?.click();
  } else if (scenario === 'stable') {
    const labels = [
      'Total · USDC',
      'Available · USDC',
      'In open channels · USDC',
    ];
    const items = () =>
      labels.map((label) => {
        const item = figure(label);
        if (!item) throw new Error('The composer lacks ' + label);
        return item;
      });
    const measure = (element: Element) => {
      const box = element.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height].map(
        (edge) => Math.round(edge * 2) / 2,
      );
    };
    const layout = () => {
      const current = bar();
      if (!current) throw new Error('No composer bar');
      return JSON.stringify({
        bar: measure(current),
        items: items().map(measure),
      });
    };
    const allBusy = (busy: string) =>
      items().every((item) => item.getAttribute('aria-busy') === busy);
    const trigger = () =>
      document.querySelector<HTMLElement>('.ui-model-trigger');
    const toggle = async () => {
      trigger()?.click();
      await new Promise((resolve) => setTimeout(resolve, toggleSettleMs));
    };
    await waitFor(
      () => labels.every((label) => value(label) !== null),
      'The composer never loads its balances',
    );
    await document.fonts.ready;
    const loaded = layout();
    const funding = window.desktopFunding;
    if (!funding) throw new Error('Missing funding bridge');
    const read = funding.balance;
    const settled = await read();
    if (!settled) throw new Error('Missing funding observation');
    let release:
      ((value: Awaited<ReturnType<typeof read>>) => void) | undefined;
    funding.balance = () =>
      new Promise<Awaited<ReturnType<typeof read>>>((resolve) => {
        release = resolve;
      });
    await toggle();
    await waitFor(() => allBusy('true'), 'The balance never enters checking');
    if (layout() !== loaded)
      throw new Error('The composer shifts while the balance loads');
    for (const label of labels) {
      const item = figure(label);
      if (
        !item?.querySelector('.pk-value-placeholder') ||
        item.querySelector('[data-value]')
      )
        throw new Error(label + ' is not a placeholder while it loads');
    }
    if (!release) throw new Error('Missing balance release');
    release(settled);
    funding.balance = read;
    await waitFor(() => allBusy('false'), 'The balance never settles');
    if (layout() !== loaded)
      throw new Error('The composer shifts after the balance loads');
    await toggle();
    funding.balance = async () => null;
    await toggle();
    await waitFor(
      () =>
        value('Total · USDC') === 'Unknown' &&
        value('Available · USDC') === 'Unknown',
      'An unread balance is not shown as Unknown',
    );
    if (layout() !== loaded) throw new Error('Unknown shifts the composer');
    funding.balance = read;
    await toggle();
  } else if (scenario === 'unconfigured') {
    for (const label of ['Total · USDC', 'Available · USDC'])
      await waitFor(
        () => value(label) === 'Unknown',
        label + ' never settles to Unknown',
      );
    if (document.querySelector('.pk-value-placeholder'))
      throw new Error('A settled unconfigured buyer keeps a placeholder');
    if (document.querySelector('.pk-tab-item[aria-busy="true"]'))
      throw new Error('A settled unconfigured buyer stays busy');
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkChannelLimit(scenario: string) {
  const maxAttempts = 200;
  const pollMs = 40;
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
  const dialog = () =>
    document.querySelector<HTMLDialogElement>('dialog[open]');
  const dialogText = () => dialog()?.textContent ?? '';
  const button = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('dialog[open] button'),
    ).find((el) => el.textContent.trim() === label);
  function setAmount(id: string, value: string) {
    const input = document.querySelector<HTMLInputElement>('#' + id);
    if (!input) throw new Error('Missing amount field ' + id);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  if (scenario === 'opening') {
    await waitFor(
      () => dialogText().includes('A channel is still opening'),
      'The opening notice did not open',
    );
    if (
      dialogText().includes('Channel spending limit reached') ||
      button('Raise limit')
    )
      throw new Error('The opening state shows the limit message');
    if (!button('Review channels'))
      throw new Error('Opening state has no Review channels');
    (
      await waitFor(
        () => button('Check again'),
        'Opening state has no Check again',
      )
    ).click();
    await waitFor(
      () => dialogText().includes('A channel is still opening'),
      'Check again dropped the opening state',
    );
  } else if (scenario === 'limit' || scenario === 'open') {
    await waitFor(
      () => dialogText().includes('Channel spending limit reached'),
      'The limit notice did not open',
    );
    for (const text of ['2.50 USDC', '2.00 USDC', '0.50 USDC'])
      if (!dialogText().includes(text))
        throw new Error('The limit notice lacks ' + text);
    if (scenario === 'limit') {
      if (!button('Review channels') || !button('Raise limit'))
        throw new Error('The limit notice lacks an action');
      setAmount('channel-limit-amount', '2');
      await waitFor(
        () => dialogText().includes('Enter at least 3.00 USDC.'),
        'A limit below the minimum was accepted',
      );
      if (!button('Raise limit')?.disabled)
        throw new Error('Raise limit stayed enabled below the minimum');
      setAmount('channel-limit-amount', '3');
      await waitFor(
        () =>
          !dialogText().includes('Enter at least') &&
          button('Raise limit')?.disabled === false,
        'A valid limit kept an error',
      );
      button('Raise limit')?.click();
      await waitFor(
        () => !dialog() && document.body.textContent.includes('Model selected'),
        'Raising the limit did not continue to the seller',
      );
      if (window.previewContinueLimit !== '3000000')
        throw new Error('The raised limit was not saved');
    }
  } else if (scenario === 'review') {
    await waitFor(
      () => dialogText().includes('Channel spending limit reached'),
      'The limit notice did not open',
    );
    (
      await waitFor(
        () => button('Review channels'),
        'Review channels is missing',
      )
    ).click();
    await waitFor(() => !dialog(), 'Review channels kept the notice open');
    await waitFor(
      () =>
        document.querySelector(
          '[role="tablist"][aria-label="Billing sections"]',
        ),
      'Review channels did not open Billing',
    );
  } else if (scenario === 'consistent') {
    await waitFor(
      () => dialogText().includes('Channel spending limit reached'),
      'The limit notice did not open',
    );
    const noticeDeposits = /Deposits in channels\D*([\d.]+)\s*USDC/.exec(
      dialogText(),
    )?.[1];
    const composerHeld = await waitFor(
      () =>
        /In open channels · USDC\s*([\d.]+)/.exec(
          document.querySelector('.pk-composer-tab')?.textContent ?? '',
        )?.[1],
      'The composer never shows its open-channel amount',
    );
    if (noticeDeposits !== '2.00' || composerHeld !== '1.60')
      throw new Error(
        'The notice shows ' +
          noticeDeposits +
          ' in deposits and the composer shows ' +
          composerHeld +
          ' open-channel USDC; expected 2.00 and 1.60',
      );
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

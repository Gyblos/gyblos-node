export async function checkChannelExhausted(
  scenario: string,
  askTitle: string,
  continueTitle: string,
  askValue: string,
  continueValue: string,
  chatView: string,
  settingsView: string,
  sendAction: string,
  replacementCode: string,
) {
  const maxAttempts = 220;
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
      (el) => !el.disabled && el.textContent?.trim() === label,
    );
  const turnText = () =>
    document.querySelector('.chat-answer')?.textContent ?? '';
  const choice = (title: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('.ui-choice')).find(
      (el) =>
        el.textContent?.includes(title) &&
        !el.closest('[inert]') &&
        !el.closest('[aria-hidden="true"]'),
    );
  const pick = (title: string) => {
    const option = choice(title);
    const input = option?.querySelector<HTMLInputElement>('input');
    if (input) input.click();
    else option?.click();
  };
  const current = () =>
    document.querySelector('[aria-current=page]')?.getAttribute('aria-label');
  const go = async (view: string) => {
    window.previewNavigate?.(
      view as Parameters<NonNullable<typeof window.previewNavigate>>[0],
    );
    await wait(
      () => current() === view,
      'Navigation did not settle on ' + view,
    );
  };
  if (scenario === 'persist') {
    await wait(
      () => Boolean(document.querySelector('#continue-limit')),
      'Missing continue limit field',
    );
    const input = document.querySelector<HTMLInputElement>('#continue-limit');
    if (!input) throw new Error('Missing continue limit field');
    if (input.value !== '5')
      throw new Error('Default continue limit is not 5 USDC');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;
    if (!setter) throw new Error('Missing input value setter');
    setter.call(input, '12');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(
      () => window.previewSettings?.continueAtomic === '12000000',
      'A valid continue limit edit was not kept in preview state',
    );
    if (!choice(askTitle)) throw new Error('Missing Ask me choice');
    pick(askTitle);
    await wait(
      () => window.previewSettings?.whenExhausted === askValue,
      'The choice was not kept in preview state',
    );
    await wait(
      () => Boolean(choice(askTitle)),
      'The choice group did not settle',
    );
    await go(chatView);
    await wait(
      () => Boolean(document.querySelector('.chat-answer')),
      'Chat did not show the stopped turn',
    );
    if (!turnText().includes('Ask me is on.'))
      throw new Error('Chat did not read the Ask me choice');
    if (!button('Open a channel'))
      throw new Error('Ask me did not offer a replacement channel');
    await go(settingsView);
    await wait(() => Boolean(choice(continueTitle)), 'Settings did not reopen');
    if (!choice(continueTitle)) throw new Error('Missing Continue choice');
    pick(continueTitle);
    await wait(
      () => window.previewSettings?.whenExhausted === continueValue,
      'Continue was not kept in preview state',
    );
    await wait(
      () => Boolean(document.querySelector('#continue-limit')),
      'Continue did not restore the limit field',
    );
    const restored =
      document.querySelector<HTMLInputElement>('#continue-limit');
    if (restored?.value !== '12')
      throw new Error('The continue limit was lost on navigation');
    await go(chatView);
    await wait(
      () => turnText().includes('Continue limit reached: 12.00 USDC'),
      'Chat did not read the raised continue limit',
    );
  } else if (scenario === 'paid-send') {
    await wait(
      () => Boolean(document.querySelector('.chat-answer')),
      'Missing seeded stopped turn',
    );
    const buyer = window.desktopX402;
    if (!buyer) throw new Error('Missing buyer bridge');
    const result = await buyer.run({
      action: sendAction,
      id: 'probe-paid',
      prompt: 'paid probe question',
      offerId: 'probe-offer',
    });
    if (
      !('failureReason' in result) ||
      result.failureReason !== replacementCode
    )
      throw new Error(
        'A paid send was answered although the channel cannot continue',
      );
  } else if (scenario === 'continued-send') {
    await wait(
      () => Boolean(document.querySelector('.chat-answer')),
      'Missing seeded continued turn',
    );
    const buyer = window.desktopX402;
    if (!buyer) throw new Error('Missing buyer bridge');
    const result = await buyer.run({
      action: sendAction,
      id: 'probe-paid',
      prompt: 'paid probe question',
      offerId: 'probe-offer',
    });
    if (!('reply' in result) || !result.reply)
      throw new Error('A paid send after a continuation was refused');
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkShortWallet(
  scenario: string,
  chatView: string,
  sendAction: string,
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
  const buttons = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
  const answers = () =>
    Array.from(document.querySelectorAll<HTMLElement>('.chat-answer'));
  const replyMarker = 'desktop interface with example data';
  const buyer = window.desktopX402;
  if (!buyer) throw new Error('Missing buyer bridge');
  if (scenario === 'free-send') {
    const composer = () =>
      document.querySelector<HTMLTextAreaElement>('.chat-page textarea');
    await wait(() => Boolean(composer()?.value), 'Missing restored draft');
    const submit = buttons('button[type=submit]').find((el) => !el.disabled);
    if (!submit) throw new Error('Cannot send the free draft');
    submit.click();
    await wait(
      () =>
        answers().some((turn) => turn.textContent?.includes(replyMarker)) &&
        !answers().at(-1)?.textContent?.includes('Not enough USDC'),
      'A free-model send was refused by the short-wallet gate',
    );
  } else if (scenario === 'paid-deposit') {
    await wait(() => answers().length > 0, 'Missing seeded failed turn');
    const result = await buyer.run({
      action: sendAction,
      id: 'probe-paid',
      prompt: 'paid probe question',
      offerId: 'probe-offer',
    });
    if (!('reply' in result) || !result.reply)
      throw new Error('A paid send within the configured deposit was refused');
    if (!answers().at(-1)?.textContent?.includes('enough to open a channel'))
      throw new Error(
        'The turn does not treat the 0.20 balance as covering the 0.10 deposit',
      );
  } else if (scenario === 'settings-persist') {
    await wait(
      () => Boolean(document.querySelector('#channel-deposit')),
      'Missing deposit field',
    );
    const input = document.querySelector<HTMLInputElement>('#channel-deposit');
    if (!input) throw new Error('Missing deposit field');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )?.set;
    if (!setter) throw new Error('Missing input value setter');
    setter.call(input, '0.25');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(
      () => window.previewSettings?.channelDepositAtomic === '250000',
      'A valid deposit edit was not kept in preview state',
    );
    window.previewNavigate?.(
      chatView as Parameters<NonNullable<typeof window.previewNavigate>>[0],
    );
    await wait(
      () => Boolean(document.querySelector('.chat-page')),
      'Chat did not open',
    );
    await wait(() => answers().length > 0, 'Missing seeded failed turn');
    if (!answers().at(-1)?.textContent?.includes('need 0.25'))
      throw new Error('Chat does not read the deposit kept in Settings');
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

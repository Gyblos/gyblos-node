export async function checkShortWallet(
  scenario: string,
  chatView: string,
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
  const buttons = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
  const button = (selector: string, label: string) =>
    buttons(selector).find((el) => el.textContent?.trim() === label);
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
  } else if (scenario === 'channels-off-paid') {
    await wait(() => answers().length > 0, 'Missing seeded failed turn');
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
        'A paid send with channels off was not stopped for consent',
      );
    const turn = answers().at(-1);
    if (
      !turn?.textContent?.includes('Automatic channels are off') ||
      !button('.chat-answer button', 'Open a channel')
    )
      throw new Error('The channels-off turn lost its ask');
  } else if (scenario === 'dialog-confirm') {
    await wait(() => answers().length > 0, 'Missing seeded failed turn');
    const open = button('.chat-answer button', 'Open a channel');
    if (!open) throw new Error('Missing Open a channel action');
    open.click();
    await wait(
      () => Boolean(document.querySelector('dialog[open].modal')),
      'The confirm dialog did not open',
    );
    const dialog = document.querySelector('dialog[open].modal');
    if (
      !dialog?.textContent?.includes('Open a channel with') ||
      !dialog.textContent.includes('for 1 USDC?')
    )
      throw new Error('The dialog does not name the seller and deposit');
    const confirm = button('dialog.modal button', 'Open channel');
    if (!confirm) throw new Error('Missing Open channel confirm');
    confirm.click();
    await wait(
      () => window.previewFunds?.channelOpen === true,
      'Confirm did not open the channel',
    );
    await wait(
      () =>
        !document.querySelector('dialog[open].modal') &&
        answers().some((turn) => turn.textContent?.includes(replyMarker)),
      'Confirm did not send the kept draft',
    );
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkPrivateKey(
  scenario: string,
  key: string,
  holdMs: number,
) {
  const maxAttempts = 200;
  const pollMs = 50;
  const earlyFraction = 4;
  const clickGraceMs = 300;
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await sleep(pollMs);
    }
    throw new Error(reason);
  };
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) =>
        !el.disabled &&
        (el.textContent?.trim() === label ||
          el.getAttribute('aria-label') === label),
    );
  const click = async (label: string) => {
    await wait(() => Boolean(button(label)), 'Missing button ' + label);
    button(label)?.click();
  };
  const keyShown = () => document.documentElement.innerHTML.includes(key);
  const dialog = () => document.querySelector('dialog[open]');
  const hold = () =>
    document.querySelector<HTMLButtonElement>('button.pk-hold');
  const status = () =>
    document.querySelector('.pk-hold-status')?.textContent ?? '';
  const pointer = (type: string) => {
    const target = hold();
    const box = target?.getBoundingClientRect();
    target?.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        isPrimary: true,
        pointerId: 1,
        clientX: (box?.left ?? 0) + (box?.width ?? 0) / 2,
        clientY: (box?.top ?? 0) + (box?.height ?? 0) / 2,
      }),
    );
  };
  const keyboard = (type: string, value: string) =>
    hold()?.dispatchEvent(
      new KeyboardEvent(type, { bubbles: true, key: value }),
    );
  const ready = async () => {
    await wait(() => Boolean(hold()), 'Missing hold button');
    if (!hold()?.classList.contains('ui-button--danger'))
      throw new Error('The hold button is not the danger button');
  };
  const early = async (start: () => void, stop: () => void) => {
    await ready();
    start();
    await wait(
      () => hold()?.dataset.holding === 'true',
      'Holding did not start',
    );
    if (!status().includes('Keep holding'))
      throw new Error('Holding was not announced');
    await sleep(holdMs / earlyFraction);
    stop();
    await sleep(holdMs);
    if (keyShown()) throw new Error('An early release revealed the key');
    if (!status().includes('Released early'))
      throw new Error('The early release was not announced');
  };
  const full = async (start: () => void, stop: () => void) => {
    await ready();
    start();
    await wait(keyShown, 'A full hold did not reveal the key');
    stop();
  };
  const pointerStart = () => pointer('pointerdown');
  const pointerStop = () => pointer('pointerup');
  const keyStart = (value: string) => () => keyboard('keydown', value);
  const keyStop = (value: string) => () => keyboard('keyup', value);

  if (scenario === 'settings') {
    await click('Show private key');
    await wait(() => Boolean(dialog()), 'The dialog did not open');
    await ready();
    hold()?.click();
    await sleep(holdMs + clickGraceMs);
    if (keyShown()) throw new Error('A click revealed the key');
    await early(pointerStart, pointerStop);
    await early(keyStart(' '), keyStop(' '));
    await full(pointerStart, pointerStop);
    await click('Hide private key');
    await wait(() => !keyShown(), 'Hide did not drop the key');
    await full(keyStart(' '), keyStop(' '));
    await click('Hide private key');
    await wait(() => !keyShown(), 'Hide did not drop the key');
    await full(keyStart('Enter'), keyStop('Enter'));
    await click('Done');
    await wait(() => !dialog(), 'Done did not close the dialog');
    if (keyShown()) throw new Error('Closing kept the key in the page');
    await click('Show private key');
    await ready();
    if (keyShown()) throw new Error('Reopening skipped the hold');
  } else if (scenario === 'delete') {
    await click('Conversation actions');
    await click('Delete…');
    await wait(() => Boolean(dialog()), 'The delete dialog did not open');
    const remove = Array.from(
      dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    ).find((el) => el.textContent?.trim() === 'Delete');
    if (!remove?.classList.contains('ui-button--danger'))
      throw new Error('Delete is not the danger button');
  } else if (scenario === 'onboarding') {
    await click('Show private key');
    await early(pointerStart, pointerStop);
    if (!button('Open Gyblos'))
      throw new Error('The ready screen lost Open Gyblos');
    await full(pointerStart, pointerStop);
    await click('Hide private key');
    await wait(() => !keyShown(), 'Hide did not drop the key');
    await click('Open Gyblos');
    await wait(
      () => !document.querySelector('.wallet-onboarding-sheet'),
      'Open Gyblos did not leave the onboarding',
    );
    if (keyShown()) throw new Error('Leaving the onboarding kept the key');
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}

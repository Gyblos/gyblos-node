export async function checkPrivateKey(scenario: string, key: string) {
  const maxAttempts = 200;
  const pollMs = 50;
  const earlyFraction = 4;
  const clickGraceMs = 300;
  const msPerSecond = 1000;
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
    document.querySelector<HTMLButtonElement>('button.ui-hold');
  const status = () =>
    document.querySelector('.ui-hold-status')?.textContent ?? '';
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
  let holdMs = 0;
  const ready = async () => {
    await wait(() => Boolean(hold()), 'Missing hold button');
    const hint = document.getElementById(
      hold()?.getAttribute('aria-describedby') ?? '',
    )?.textContent;
    holdMs = Number(/([\d.]+) seconds/.exec(hint ?? '')?.[1]) * msPerSecond;
    if (!(holdMs > 0)) throw new Error('Missing the hold duration hint');
    if (!hold()?.classList.contains('ui-button--danger'))
      throw new Error('The hold button is not the danger button');
    const swatch = document.createElement('span');
    swatch.style.color = 'var(--pk-danger)';
    hold()?.parentElement?.append(swatch);
    const red = getComputedStyle(swatch).color;
    swatch.remove();
    if (getComputedStyle(hold() ?? document.body).backgroundColor !== red)
      throw new Error('The hold button is not red');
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
    for (const label of ['Copy private key', 'Hide private key'])
      if (!button(label)) throw new Error('Missing button ' + label);
    if (!document.body.innerText.includes('Import private key'))
      throw new Error('Missing the import hint');
  };
  const type = (label: string, value: string) => {
    const field = Array.from(document.querySelectorAll('label')).find((el) =>
      el.textContent?.trim().startsWith(label),
    );
    const input =
      field?.querySelector('input') ??
      (field?.htmlFor ? document.getElementById(field.htmlFor) : null);
    if (!(input instanceof HTMLInputElement))
      throw new Error('Missing field ' + label);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const title = () =>
    document.querySelector('#wallet-onboarding-title')?.textContent ?? '';
  const focused = (label: string) => {
    const active = document.activeElement;
    if (
      !(active instanceof HTMLButtonElement) ||
      (active.textContent?.trim() !== label &&
        active.getAttribute('aria-label') !== label)
    )
      throw new Error('Focus is not on ' + label);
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
    focused('Hide private key');
    await click('Hide private key');
    await wait(() => !keyShown(), 'Hide did not drop the key');
    await wait(() => Boolean(hold()), 'Missing hold button');
    focused('Hold to show key');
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
    const swatch = document.createElement('span');
    swatch.style.color = 'var(--pk-danger)';
    remove.parentElement?.append(swatch);
    const red = getComputedStyle(swatch).color;
    swatch.remove();
    if (getComputedStyle(remove).backgroundColor !== red)
      throw new Error('Delete is not red');
  } else if (scenario === 'onboarding') {
    const password = 'preview recovery phrase';
    await click('Set up wallet');
    await wait(
      () => title() === 'Save your recovery file',
      'Setup did not reach the recovery file step',
    );
    if (button('Show private key'))
      throw new Error('The key was offered before the ready screen');
    type('Recovery password', password);
    type('Type it again', password);
    await click('Save recovery file…');
    await wait(
      () => title() === 'Your wallet is ready',
      'The flow did not finish',
    );
    await click('Show private key');
    await wait(() => Boolean(hold()), 'Missing hold button');
    focused('Hold to show key');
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

export async function walkOnboarding(checkStep: boolean, stopAt: number) {
  const maxAttempts = 220;
  const pollMs = 50;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const sheet = () =>
    document.querySelector<HTMLElement>('.wallet-onboarding-sheet');
  const title = () =>
    document.querySelector('#wallet-onboarding-title')?.textContent ?? '';
  const visibleButtons = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
      (el) => el.getBoundingClientRect().width > 0,
    );
  const click = (label: string) => {
    const target = visibleButtons().find(
      (el) => el.textContent?.trim() === label && !el.disabled,
    );
    if (!target) throw new Error('Missing button ' + label);
    target.click();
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
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const snapshots: {
    title: string;
    step: string;
    text: string;
    buttons: string[];
    whyBeforeField: boolean;
  }[] = [];
  const snap = () => {
    const root = sheet();
    const text = root?.innerText ?? '';
    const why = Array.from(
      root?.querySelectorAll<HTMLElement>('.pk-notice') ?? [],
    ).find((el) => el.textContent?.includes('so you can get your money back'));
    const field = root?.querySelector('input');
    snapshots.push({
      title: title(),
      step:
        document.querySelector('.wallet-onboarding-count')?.textContent ?? '',
      text,
      buttons: visibleButtons().map((el) => el.textContent?.trim() ?? ''),
      whyBeforeField: Boolean(
        why &&
        field &&
        why.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    });
    return snapshots.length >= stopAt;
  };
  const finish = () => {
    document.documentElement.dataset.probePassed = JSON.stringify(snapshots);
  };
  const password = 'preview recovery phrase';
  await wait(() => title() !== '', 'Missing onboarding sheet');
  if (snap()) return finish();
  click('Set up wallet');
  await wait(
    () => title() === 'Save your recovery file',
    'Setup did not reach the recovery file step',
  );
  if (snap()) return finish();
  type('Recovery password', password);
  type('Type it again', password);
  click('Save recovery file…');
  if (checkStep) {
    await wait(
      () => title() === 'Check your recovery file',
      'Saving did not reach the check step',
    );
    if (snap()) return finish();
    type('Recovery password', password);
    click('Open recovery file…');
  }
  await wait(
    () =>
      title() === 'Your wallet is ready' ||
      Boolean(sheet()?.querySelector('[data-tone="danger"]')),
    'The flow did not finish',
  );
  snap();
  finish();
}

const maxAttempts = 220;
const pollMs = 50;
async function wait(read: () => boolean, reason: string) {
  for (let i = 0; i < maxAttempts; i++) {
    if (read()) return;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(reason);
}

async function collectOnboarding(stopAt: number, changeFolder = false) {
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
  const facts = (): Record<string, string> =>
    Object.fromEntries(
      Array.from(
        sheet()?.querySelectorAll<HTMLInputElement>('input[readonly]') ?? [],
      ).map((input) => {
        const field = input.closest('.ui-field');
        const label =
          input.getAttribute('aria-label') ??
          field?.querySelector('label')?.textContent ??
          '';
        return [label.trim(), input.value];
      }),
    );
  const snapshots: {
    title: string;
    step: string;
    text: string;
    buttons: string[];
    words: number;
    facts: Record<string, string>;
    tips: string[];
    links: { text: string; href: string; target: string; rel: string }[];
  }[] = [];
  const snap = () => {
    const root = sheet();
    const text = root?.innerText ?? '';
    snapshots.push({
      title: title(),
      step:
        document.querySelector('.wallet-onboarding-brand .pk-tag')
          ?.textContent ?? '',
      text,
      buttons: visibleButtons().map((el) => el.textContent?.trim() ?? ''),
      words: text.split(/\s+/).filter(Boolean).length,
      facts: facts(),
      tips: Array.from(root?.querySelectorAll('[role="tooltip"]') ?? []).map(
        (el) => el.textContent?.trim() ?? '',
      ),
      links: Array.from(root?.querySelectorAll('a') ?? []).map((el) => ({
        text: el.textContent?.trim() ?? '',
        href: el.href,
        target: el.target,
        rel: el.rel,
      })),
    });
    return snapshots.length >= stopAt;
  };
  const password = 'preview recovery phrase';
  await wait(() => !!sheet(), 'Missing first-run screen');
  if (sheet()?.querySelector('#welcome-title')) click('Continue');
  await wait(() => title() !== '', 'Missing onboarding sheet');
  if (snap()) return snapshots;
  click('Set up wallet');
  await wait(
    () => title() === 'Save your recovery file',
    'Setup did not reach the recovery file step',
  );
  if (snap()) return snapshots;
  if (changeFolder) click('Change…');
  type('Recovery password', password);
  type('Type it again', password);
  click('Save recovery file…');
  await wait(
    () =>
      title() === 'Your wallet is ready' ||
      Boolean(sheet()?.querySelector('[data-tone="danger"]')),
    'The flow did not finish',
  );
  if (title() === 'Your wallet is ready')
    await wait(
      () => Boolean(facts()['Recovery file']),
      'The ready screen did not name the recovery file',
    );
  snap();
  return snapshots;
}

export async function walkOnboarding(stopAt: number, changeFolder = false) {
  const snapshots = await collectOnboarding(stopAt, changeFolder);
  document.documentElement.dataset.probePassed = JSON.stringify(snapshots);
}

export async function openSkipDialog() {
  await collectOnboarding(2);
  const skip = Array.from(document.querySelectorAll('button')).find(
    (el) => el.textContent?.trim() === 'Skip for now',
  );
  if (!skip) throw new Error('Missing button Skip for now');
  skip.click();
  await wait(
    () => document.querySelector('dialog[open]') !== null,
    'Missing skip dialog',
  );
  const text =
    document.querySelector<HTMLElement>('dialog[open]')?.innerText ?? '';
  document.documentElement.dataset.probePassed = JSON.stringify({
    text,
    words: text.split(/\s+/).filter(Boolean).length,
  });
}

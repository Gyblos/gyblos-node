export async function checkCopyFeedback() {
  const maxAttempts = 400;
  const pollMs = 25;
  const minShownMs = 1500;
  const maxShownMs = 2600;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const copyButton = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('button.pk-copy'),
    ).find(
      (el) =>
        el.getAttribute('aria-label') === 'Copy wallet address' && !el.disabled,
    );
  const feedback = () => document.querySelector('.pk-copy-feedback');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async () => undefined },
  });
  await wait(() => Boolean(copyButton()), 'Missing wallet address copy action');
  copyButton()?.click();
  await wait(
    () => feedback()?.textContent === 'Copied',
    'Missing Copied confirmation',
  );
  const node = feedback();
  if (node?.getAttribute('role') !== 'status' || !node.querySelector('svg'))
    throw new Error('Copied confirmation is not a visible status with an icon');
  const shownAt = performance.now();
  await wait(() => !feedback(), 'Copied confirmation did not clear');
  const shownFor = performance.now() - shownAt;
  if (shownFor < minShownMs || shownFor > maxShownMs)
    throw new Error(
      'Copied confirmation lasted ' + Math.round(shownFor) + ' ms',
    );
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkFooterPinned(state: string) {
  const maxAttempts = 400;
  const pollMs = 25;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const update = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('button.pk-update'),
    ).find((el) => el.textContent?.trim() === 'Update to 0.2.0');
  const dialog = () =>
    Array.from(document.querySelectorAll('dialog[open]')).find((el) =>
      el.textContent?.includes('Open download page'),
    );
  if (state === 'available') {
    await wait(() => Boolean(update()), 'Missing Update to 0.2.0 button');
    if (update()?.getAttribute('aria-haspopup') !== 'dialog')
      throw new Error('Update button does not open a dialog');
    update()?.click();
    await wait(() => Boolean(dialog()), 'Missing consent dialog');
    const labels = Array.from(dialog()?.querySelectorAll('button') ?? []).map(
      (el) => el.textContent?.trim(),
    );
    if (!labels.includes('Later') || !labels.includes('Open download page'))
      throw new Error('Consent dialog lacks Later or Open download page');
  } else throw new Error('Unknown footer state');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkFooterIdle() {
  const maxAttempts = 400;
  const pollMs = 25;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  await wait(
    () => Boolean(document.querySelector('footer.preview-status-bar')),
    'Missing status bar',
  );
  const footer = document.querySelector('footer.preview-status-bar');
  if (footer?.querySelector('.preview-update-refresh'))
    throw new Error('Footer still shows an idle check icon');
  if (footer?.querySelector('button.pk-update'))
    throw new Error('Footer shows an update without a newer version');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkInstallPrompt(title: string, action: string) {
  const maxAttempts = 400;
  const pollMs = 25;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const prompt = () =>
    Array.from(document.querySelectorAll('dialog[open]')).find((el) =>
      el.textContent?.includes(title),
    );
  await wait(() => Boolean(prompt()), 'Missing Applications prompt: ' + title);
  const labels = Array.from(prompt()?.querySelectorAll('button') ?? []).map(
    (el) => el.textContent?.trim(),
  );
  if (!labels.includes('Not now') || !labels.includes(action))
    throw new Error('Applications prompt lacks its two actions: ' + title);
  Array.from(prompt()?.querySelectorAll('button') ?? [])
    .find((el) => el.textContent?.trim() === 'Not now')
    ?.click();
  await wait(() => !prompt(), 'Not now did not close the prompt');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkApplicationsPrompt() {
  await checkInstallPrompt(
    'Move Gyblos to Applications?',
    'Move to Applications',
  );
}

export async function checkApplicationsPromptAbsent() {
  const settleMs = 400;
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  const titles = [
    'Move Gyblos to Applications?',
    'Gyblos is already in Applications',
    'Gyblos is already open from Applications',
  ];
  const shown = Array.from(document.querySelectorAll('dialog[open]')).some(
    (el) => titles.some((title) => el.textContent?.includes(title)),
  );
  if (shown) throw new Error('Applications prompt shows without its parameter');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkWalletAddressAligned() {
  const maxAttempts = 400;
  const pollMs = 25;
  const elements = () => ({
    copy: document.querySelector<HTMLElement>(
      '.preview-method-row .preview-method-copy',
    ),
    address: document.querySelector<HTMLElement>('li.preview-method-address'),
  });
  let found = elements();
  for (let i = 0; i < maxAttempts && !(found.copy && found.address); i++) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    found = elements();
  }
  const { copy, address } = found;
  if (!copy || !address) throw new Error('Wallet address row is missing');
  const field = address.lastElementChild;
  if (!(field instanceof HTMLElement))
    throw new Error('Wallet address row has no value field');
  if (
    Math.abs(
      field.getBoundingClientRect().left - copy.getBoundingClientRect().left,
    ) > 1
  )
    throw new Error('Wallet address row is not aligned with the wallet text');
  document.documentElement.dataset.probePassed = 'yes';
}

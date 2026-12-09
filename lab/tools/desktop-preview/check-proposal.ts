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
  const refresh = () =>
    document.querySelector<HTMLButtonElement>('.preview-update-refresh');
  const note = () =>
    document.querySelector('.preview-update-current')?.textContent ?? '';
  const update = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('button.pk-update'),
    ).find((el) => el.textContent?.trim() === 'Update to 0.2.0');
  const dialog = () =>
    Array.from(document.querySelectorAll('dialog[open]')).find((el) =>
      el.textContent?.includes('Gyblos 0.2.0'),
    );
  if (state === 'checking') {
    await wait(
      () =>
        refresh()?.getAttribute('aria-label') === 'Checking for updates' &&
        Boolean(refresh()?.disabled),
      'Missing checking state',
    );
    if (!document.querySelector('.preview-spin'))
      throw new Error('Missing spinner');
  } else if (state === 'current') {
    await wait(() => note() === 'Up to date', 'Missing Up to date note');
    if (refresh()?.getAttribute('aria-label') !== 'Check for updates')
      throw new Error('Up to date state hides the refresh action');
  } else if (state === 'available') {
    await wait(() => Boolean(update()), 'Missing Update to 0.2.0 button');
    if (update()?.getAttribute('aria-haspopup') !== 'dialog')
      throw new Error('Update button does not open a dialog');
    update()?.click();
    await wait(
      () => Boolean(dialog()?.querySelector('progress')),
      'Missing progress dialog',
    );
    const labels = Array.from(dialog()?.querySelectorAll('button') ?? []).map(
      (el) => el.textContent?.trim(),
    );
    if (labels.includes('Later') || labels.includes('Download and install'))
      throw new Error(
        'Progress dialog still offers Later or Download and install',
      );
  } else throw new Error('Unknown footer state');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkFooterCheck() {
  const maxAttempts = 400;
  const pollMs = 25;
  const minRevertMs = 2400;
  const maxRevertMs = 3600;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const refresh = () =>
    document.querySelector<HTMLButtonElement>('.preview-update-refresh');
  const note = () => document.querySelector('.preview-update-current');
  await wait(
    () =>
      refresh()?.getAttribute('aria-label') === 'Check for updates' &&
      !refresh()?.disabled,
    'Missing idle refresh',
  );
  refresh()?.click();
  await wait(
    () =>
      refresh()?.getAttribute('aria-label') === 'Checking for updates' &&
      Boolean(refresh()?.disabled),
    'Missing checking state',
  );
  await wait(
    () => note()?.textContent === 'Up to date',
    'Missing Up to date after the check',
  );
  const shownAt = performance.now();
  await wait(() => !note(), 'Up to date did not return to idle');
  const shownFor = performance.now() - shownAt;
  if (shownFor < minRevertMs || shownFor > maxRevertMs)
    throw new Error('Up to date lasted ' + Math.round(shownFor) + ' ms');
  await wait(
    () => refresh()?.getAttribute('aria-label') === 'Check for updates',
    'Missing idle state',
  );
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

export async function checkFooterDownloadFlow() {
  const maxAttempts = 400;
  const pollMs = 25;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const action = (label: string | RegExp) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('button.pk-update'),
    ).find((el) => {
      const text = el.textContent?.trim() ?? '';
      return typeof label === 'string' ? text === label : label.test(text);
    });
  const dialog = () =>
    Array.from(document.querySelectorAll('dialog[open]')).find((el) =>
      el.textContent?.includes('Gyblos 0.2.0'),
    );
  await wait(
    () => Boolean(action('Update to 0.2.0')),
    'Missing Update to 0.2.0',
  );
  action('Update to 0.2.0')?.click();
  await wait(
    () => Boolean(dialog()?.querySelector('progress')),
    'Missing progress dialog after the footer press',
  );
  const buttonsOf = () =>
    Array.from(dialog()?.querySelectorAll('button') ?? [])
      .map((el) => el.textContent?.trim() ?? '')
      .filter((text) => text !== '');
  if (buttonsOf().length !== 0)
    throw new Error('Progress dialog shows buttons while downloading');
  await wait(
    () => Boolean(action(/^Downloading \d+%$/)),
    'Missing downloading footer',
  );
  await wait(() => Boolean(action('Update ready')), 'Download did not finish');
  await wait(
    () => buttonsOf().join('|') === 'Restart app',
    'Ready dialog does not offer only Restart app',
  );
  if (document.body.textContent?.includes('Open download page'))
    throw new Error('Release-page action still shown');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkFooterFlow(state: string) {
  const maxAttempts = 400;
  const pollMs = 25;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const action = (label: string | RegExp) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('button.pk-update'),
    ).find((el) => {
      const text = el.textContent?.trim() ?? '';
      return typeof label === 'string' ? text === label : label.test(text);
    });
  if (state === 'downloading') {
    await wait(
      () => Boolean(action(/^Downloading \d+%$/)),
      'Missing downloading state',
    );
  } else if (state === 'ready') {
    await wait(() => Boolean(action('Update ready')), 'Missing Update ready');
    action('Update ready')?.click();
    await wait(
      () =>
        Array.from(document.querySelectorAll('dialog[open] button')).some(
          (el) => el.textContent?.trim() === 'Restart app',
        ),
      'Ready dialog lacks Restart app',
    );
  } else if (state === 'failed') {
    await wait(() => Boolean(action('Update failed')), 'Missing Update failed');
    if (action('Update failed')?.getAttribute('aria-haspopup') !== 'dialog')
      throw new Error('Update failed does not open a dialog');
    action('Update failed')?.click();
    await wait(
      () =>
        Array.from(document.querySelectorAll('dialog[open]')).some(
          (el) =>
            el.textContent?.includes(
              'Could not update. Nothing was changed.',
            ) && el.textContent?.includes('Try again'),
        ),
      'Failure dialog lacks the unchanged-app message or Try again',
    );
  } else throw new Error('Unknown flow state');
  document.documentElement.dataset.probePassed = 'yes';
}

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

async function waitFor(read: () => boolean, reason: string) {
  const maxAttempts = 400;
  const pollMs = 25;
  for (let i = 0; i < maxAttempts; i++) {
    if (read()) return;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(reason);
}

function updateNotice() {
  return document.querySelector<HTMLElement>('.pk-update-notice');
}

function noticeActions() {
  return Array.from(updateNotice()?.querySelectorAll('button') ?? []).map(
    (el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '',
  );
}

function footerUpdate(label: string | RegExp) {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('button.pk-update'),
  ).find((el) => {
    const text = el.textContent?.trim() ?? '';
    return typeof label === 'string' ? text === label : label.test(text);
  });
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

export async function checkUpdateAutoFlow() {
  await waitFor(
    () =>
      updateNotice()?.dataset.state === 'downloading' &&
      Boolean(updateNotice()?.querySelector('progress')),
    'Download did not start on its own',
  );
  if (noticeActions().join('|') !== 'Dismiss update notice')
    throw new Error('Downloading notice offers more than Dismiss');
  await waitFor(
    () => updateNotice()?.dataset.state === 'ready',
    'Download did not finish',
  );
  if (noticeActions().join('|') !== 'Dismiss update notice|Restart app')
    throw new Error('Ready notice does not offer only Restart app');
  updateNotice()
    ?.querySelector<HTMLButtonElement>(
      'button[aria-label="Dismiss update notice"]',
    )
    ?.click();
  await waitFor(() => !updateNotice(), 'Dismiss did not hide the notice');
  await waitFor(
    () => Boolean(footerUpdate('Update ready')),
    'Footer lost Update ready after Dismiss',
  );
  footerUpdate('Update ready')?.click();
  await waitFor(
    () => updateNotice()?.dataset.state === 'ready',
    'Footer press did not reopen the ready notice',
  );
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkFooterFlow(state: string) {
  if (state === 'downloading') {
    await waitFor(
      () => Boolean(footerUpdate(/^Downloading \d+%$/)),
      'Missing downloading footer',
    );
    await waitFor(
      () =>
        updateNotice()?.dataset.state === 'downloading' &&
        Boolean(updateNotice()?.querySelector('progress')) &&
        Boolean(updateNotice()?.textContent?.includes('42%')),
      'Missing downloading notice with progress at 42%',
    );
  } else if (state === 'verifying') {
    await waitFor(
      () => Boolean(footerUpdate('Checking update')),
      'Missing Checking update footer',
    );
    await waitFor(
      () =>
        updateNotice()?.dataset.state === 'verifying' &&
        Boolean(updateNotice()?.textContent?.includes('Checking')),
      'Missing verifying notice',
    );
    if (noticeActions().join('|') !== 'Dismiss update notice')
      throw new Error('Verifying notice offers an action');
  } else if (state === 'ready') {
    await waitFor(
      () => Boolean(footerUpdate('Update ready')),
      'Missing Update ready',
    );
    await waitFor(
      () => updateNotice()?.dataset.state === 'ready',
      'Missing ready notice',
    );
    if (noticeActions().join('|') !== 'Dismiss update notice|Restart app')
      throw new Error('Ready notice lacks only Restart app');
  } else if (state === 'dismissed') {
    await waitFor(
      () => Boolean(footerUpdate('Update ready')),
      'Missing Update ready',
    );
    if (updateNotice()) throw new Error('Dismissed notice is still shown');
  } else if (state === 'failed') {
    await waitFor(
      () => Boolean(footerUpdate('Update failed')),
      'Missing Update failed',
    );
    await waitFor(
      () =>
        updateNotice()?.dataset.state === 'failed' &&
        Boolean(
          updateNotice()?.textContent?.includes(
            'Could not update. Nothing was changed.',
          ),
        ) &&
        noticeActions().includes('Try again'),
      'Failure notice lacks the unchanged-app message or Try again',
    );
  } else throw new Error('Unknown flow state');
  document.documentElement.dataset.probePassed = 'yes';
}

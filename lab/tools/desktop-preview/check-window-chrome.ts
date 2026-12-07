export async function checkWindowChrome(platform: string, fullscreen = false) {
  const maxAttempts = 100;
  const pollMs = 50;
  const tolerance = 1;
  let header: HTMLElement | null = null;
  let edge: HTMLElement | null = null;
  for (let attempt = 0; attempt < maxAttempts && !(header && edge); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    header = document.querySelector<HTMLElement>('.ui-window-chrome');
    edge = document.querySelector<HTMLElement>('.preview-new-chat');
  }
  if (!header || !edge) throw new Error('Missing title bar');
  header.dataset.platform = platform;
  if (fullscreen) header.dataset.fullscreen = 'true';
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const frame = header.closest<HTMLElement>('.desktop-frame');
  if (!frame) throw new Error('Missing frame');
  const rail = parseFloat(
    getComputedStyle(frame).getPropertyValue('--navigation-rail-width'),
  );
  const toggle = header
    .querySelector('[aria-controls="app-sidebar"]')
    ?.getBoundingClientRect();
  const back = header
    .querySelector('button[aria-label="Go back"]')
    ?.getBoundingClientRect();
  if (!toggle || !back || !rail) throw new Error('Missing controls');
  if (back.left < rail + tolerance) throw new Error('Back crosses the rail');
  if (platform !== 'darwin' || fullscreen) {
    if (toggle.left < 0 || toggle.right > rail)
      throw new Error('Toggle outside the rail');
    const content = edge.getBoundingClientRect().left;
    if (Math.abs(back.left - content) > tolerance)
      throw new Error('Back ' + back.left + ' not at content ' + content);
  }
  document.documentElement.dataset.layoutPassed = platform;
}

export async function checkDialogFocus() {
  const maxAttempts = 100;
  const pollMs = 50;
  const settleMs = 400;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const dialog = document.querySelector('dialog[open]');
    const title = dialog?.querySelector('h2');
    if (dialog && title) {
      await new Promise((resolve) => setTimeout(resolve, settleMs));
      if (document.activeElement !== title)
        throw new Error(
          'Focus on ' + (document.activeElement?.tagName ?? 'nothing'),
        );
      for (const tip of dialog.querySelectorAll('.ui-tooltip'))
        if (getComputedStyle(tip).visibility !== 'hidden')
          throw new Error('Visible tooltip ' + tip.textContent);
      document.documentElement.dataset.layoutPassed = 'focused';
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('Missing dialog');
}

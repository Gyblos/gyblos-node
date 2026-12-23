const pollMs = 20;
const maxAttempts = 250;
const sizePx = 30;

async function waitFor<Value>(read: () => Value, message: string) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(message);
}

const controls =
  '.composer-leading > .ui-icon-button, .composer-leading > .preview-thinking';
const round = (button: Element) => {
  const { width, height } = button.getBoundingClientRect();
  return Math.abs(width - sizePx) <= 1 && Math.abs(height - sizePx) <= 1;
};
const allRound = () =>
  Array.from(document.querySelectorAll(controls)).every(round);

export async function checkNoThinking() {
  await waitFor(
    () =>
      document.querySelector(
        '.preview-thinking[aria-label="Thinking"][aria-disabled="true"]',
      ),
    'A model that cannot think lost its dimmed control',
  );
  await waitFor(allRound, 'The round buttons have other sizes');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkThinking() {
  const toggle = await waitFor(
    () =>
      document.querySelector<HTMLElement>(
        '.preview-thinking[aria-pressed="true"]',
      ),
    'Missing the thinking switch, on',
  );
  const label = toggle.querySelector('span');
  await waitFor(
    () => label && label.getBoundingClientRect().width >= label.scrollWidth - 1,
    'The word Thinking is cut',
  );
  const bar = document.querySelector('.composer-bottom');
  if (!bar || bar.scrollWidth > bar.clientWidth + 1)
    throw new Error('The composer controls overflow');
  toggle.click();
  await waitFor(
    () => toggle.getAttribute('aria-pressed') === 'false' && allRound(),
    'One click does not turn thinking off',
  );
  toggle.click();
  await waitFor(
    () => toggle.getAttribute('aria-pressed') === 'true' && !round(toggle),
    'One click does not turn thinking on',
  );
  document.documentElement.dataset.probePassed = 'yes';
}

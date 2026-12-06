export async function checkPortalSetup() {
  const maxAttempts = 100;
  const pollMs = 50;

  function liveElement(selector: string) {
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
      (candidate) =>
        !candidate.closest('[inert]') &&
        candidate.getBoundingClientRect().width,
    );
  }

  async function visible(selector: string) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const element = liveElement(selector);
      if (element) return element;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error('Missing ' + selector);
  }

  async function button(text: string) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const element = Array.from(document.querySelectorAll('button')).find(
        (candidate) =>
          !candidate.closest('[inert]') &&
          candidate.getBoundingClientRect().width &&
          candidate.textContent?.trim() === text,
      );
      if (element) return element;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error('Missing button ' + text);
  }

  function enter(input: HTMLElement, value: string) {
    if (!(input instanceof HTMLInputElement))
      throw new Error('Missing input element');
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set;
    if (!setter) throw new Error('Missing input setter');
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  enter(await visible('#portal-setup-url'), 'https://example.com');
  enter(await visible('#portal-setup-token'), 'abc+/_=');
  (await button('Review sharing')).click();
  (await button('Save and start sharing')).click();
  const field = await visible('#preview-portal-url');
  if (!(field instanceof HTMLInputElement))
    throw new Error('Missing public URL input');
  if (field.value !== 'https://example.com/v1')
    throw new Error('Public URL is ' + field.value);
  (await button('Open Keys')).click();
  const adjust = await visible('button[aria-label^="Adjust limit"]');
  if (document.querySelector('.preview-portal-page[data-locked="true"]'))
    throw new Error('Keys remain read-only after setup');
  adjust.click();
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const title = Array.from(document.querySelectorAll('dialog h2')).find(
      (candidate) => candidate.textContent?.startsWith('Spending limit ·'),
    );
    if (title) {
      document.documentElement.dataset.layoutPassed = 'verified';
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('Adjust limit did not open');
}

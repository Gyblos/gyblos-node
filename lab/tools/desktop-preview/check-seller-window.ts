import type { previewDesktopCatalog } from './seller-listings';

export async function checkSellerWindow(
  catalog: ReturnType<typeof previewDesktopCatalog> | undefined,
  scenario: 'by-hand' | 'free-left',
) {
  const maxAttempts = 200;
  const pollMs = 40;
  const model = scenario === 'by-hand' ? 'llama-3.2-3b' : 'qwen3-0.6b';
  const dearer = 'c7d2';
  async function until<T>(
    observe: () => T | null | undefined | false,
    reason: string,
  ): Promise<T> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const result = observe();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  }
  const press = async (reason: string, find: (button: Element) => boolean) =>
    (
      await until(
        () =>
          Array.from(document.querySelectorAll('button')).find(
            (button) => !button.closest('[inert]') && find(button),
          ),
        reason,
      )
    ).click();
  const inDialog = (label: string) => (button: Element) =>
    !!button.closest('dialog[open]') && button.textContent.trim() === label;
  const dialog = () => document.querySelector('dialog[open]');
  const usable = () =>
    Array.from(document.querySelectorAll('button')).some(
      (button) => inDialog('Use this model')(button) && !button.disabled,
    );
  if (!catalog) throw new Error('Missing synthetic catalog');
  const summary = catalog.summary.bind(catalog);

  await press('Missing Models', (button) =>
    [button.getAttribute('aria-label'), button.textContent.trim()].includes(
      'Models',
    ),
  );
  await press(
    'Missing the model',
    (button) =>
      button.matches('.preview-model-head') &&
      button.getAttribute('title') === model,
  );
  if (scenario === 'by-hand')
    await press(
      'Missing the dearer offer',
      (button) => !!button.getAttribute('aria-label')?.includes(dearer),
    );
  else await press('Missing Cheapest', inDialog('Cheapest'));
  await until(usable, 'The choice cannot be used');

  catalog.summary = async () => {
    throw new Error('Synthetic failed read');
  };
  await until(() => !dialog(), 'The window ignored the empty list');
  catalog.summary = async () => {
    const result = await summary();
    return scenario === 'by-hand'
      ? result
      : { ...result, models: result.models.filter(({ free }) => !free) };
  };
  const back = await until(dialog, 'The window never came back');
  if (scenario === 'by-hand') {
    const row = back
      .querySelector(`button[aria-label*="${dearer}"]`)
      ?.closest('tr');
    if (!row?.textContent.includes('Selected') || !usable())
      throw new Error('The window forgot the offer picked by hand');
  } else if (usable())
    throw new Error('A paid offer replaced the free one by itself');
  document.documentElement.dataset.probePassed = 'yes';
}

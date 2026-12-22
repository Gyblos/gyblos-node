const ATTEMPTS = 100;
const POLL_MS = 50;

export async function checkChannelsAction() {
  const wait = async (find: () => HTMLElement | undefined) => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const found = find();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new Error('Missing element');
  };
  const button = await wait(() =>
    Array.from(document.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === 'Check channels',
    ),
  );
  button.click();
  await wait(
    () =>
      document.querySelector<HTMLElement>(
        '#preview-tab-channels[aria-selected="true"]',
      ) ?? undefined,
  );
  document.documentElement.dataset.probePassed = 'channels';
}

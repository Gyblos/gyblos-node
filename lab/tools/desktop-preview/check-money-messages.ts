export async function checkChannelsAction() {
  const wait = async (find: () => HTMLElement | undefined) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const found = find();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 50));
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

export async function checkPrivateKey(key: string) {
  const maxAttempts = 200;
  const pollMs = 50;
  const wait = async (read: () => boolean, reason: string) => {
    for (let i = 0; i < maxAttempts; i++) {
      if (read()) return;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  };
  const button = (label: string) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
      (el) =>
        !el.disabled &&
        (el.textContent?.trim() === label ||
          el.getAttribute('aria-label') === label),
    );
  const click = async (label: string) => {
    await wait(() => Boolean(button(label)), 'Missing button ' + label);
    button(label)?.click();
  };
  const keyShown = () => document.documentElement.innerHTML.includes(key);
  const dialog = () => document.querySelector('dialog[open]');

  await click('Show private key');
  await wait(() => Boolean(dialog()), 'The warning did not open');
  if (keyShown()) throw new Error('The key appeared before the warning');
  await click('Show key');
  await wait(keyShown, 'Confirming the warning did not show the key');
  await click('Hide private key');
  await wait(() => !keyShown(), 'Hide did not drop the key');
  await click('Show key');
  await wait(keyShown, 'Show again did not reveal the key');
  await click('Done');
  await wait(() => !dialog(), 'Done did not close the dialog');
  if (keyShown()) throw new Error('Closing kept the key in the page');
  await click('Show private key');
  await wait(() => Boolean(dialog()), 'The warning did not reopen');
  if (keyShown()) throw new Error('Reopening skipped the warning');
  await click('Cancel');
  await wait(() => !dialog(), 'Cancel did not close the warning');
  document.documentElement.dataset.probePassed = 'yes';
}

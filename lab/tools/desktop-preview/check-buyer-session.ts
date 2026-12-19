export async function walkBuyerSession() {
  const maxAttempts = 100;
  const pollMs = 50;
  const button = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (el) => !el.disabled && el.textContent?.trim() === label,
    );
  const click = async (label: string) => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const target = button(label);
      if (target) {
        target.focus();
        target.click();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error('Missing button ' + label);
  };
  await click('Sign in with GitHub');
  await click('Simulate approval');
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (!document.activeElement?.closest('dialog'))
    throw new Error('Link confirmation lost keyboard focus');
  await click('Not now');
  await click('Sign in with GitHub');
  await click('Simulate approval');
  await click('Link this profile');
  await click('Manage session');
  await click('Sign out here');
  await click('Sign in with GitHub');
  await click('Simulate approval');
  await click('Manage session');
  await click('Sign out everywhere');
  await click('Confirm sign out');
  await click('Sign in with GitHub');
  document.documentElement.dataset.probePassed = 'ok';
}

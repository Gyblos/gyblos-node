declare global {
  interface Window {
    desktopSecrets?: { releaseClipboard(): Promise<void> };
  }
}

export async function releaseSecretClipboard() {
  await window.desktopSecrets?.releaseClipboard().catch(() => {});
}

export async function unlockMarkedWallet(
  session: { unlockExisting(): Promise<unknown> },
  readMarker: () => Promise<unknown>,
) {
  try {
    if (await readMarker()) await session.unlockExisting();
  } catch {
    return;
  }
}

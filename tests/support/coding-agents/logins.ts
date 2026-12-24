import type { CliE2eHost } from '../cli-e2e-host';

const RENEW_MS = 120_000;

export async function withFreshLogins<T>(
  host: Pick<CliE2eHost, 'renewLogins'>,
  work: () => Promise<T>,
): Promise<T> {
  const failures: unknown[] = [];
  let renewal = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal
      .then(host.renewLogins)
      .catch((error: unknown) => void failures.push(error));
  }, RENEW_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    await renewal;
    if (failures.length)
      console.error(`${failures.length} login renewals failed`);
  }
}

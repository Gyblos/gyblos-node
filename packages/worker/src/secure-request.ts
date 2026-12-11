export const WORKER_PROTOCOLS = {
  SECURE: 'https:',
  LOOPBACK: 'http:',
} as const;

export function isSecureRequest(
  url: string,
  development: boolean,
  loopbackHosts: ReadonlySet<string>,
) {
  const { protocol, hostname } = new URL(url);
  return (
    protocol === WORKER_PROTOCOLS.SECURE ||
    (development &&
      protocol === WORKER_PROTOCOLS.LOOPBACK &&
      loopbackHosts.has(hostname))
  );
}

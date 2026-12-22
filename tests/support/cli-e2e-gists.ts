import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import { IDENTITY_CLAIM } from '@gyblos/protocol/identity-claim';

export async function cliE2eGists() {
  const files = new Map<string, string>();
  let available = true;
  const rawPath = (account: string, gist: string, file: string) =>
    `/${account}/${gist}/raw/${file}`;
  const server = createServer((request, response) => {
    const path = request.url ?? '';
    const whole = path.endsWith('/raw')
      ? [...files].find(([name]) => name.startsWith(path + '/'))?.[1]
      : files.get(path);
    if (!available) response.writeHead(HTTP_STATUS.serviceUnavailable).end();
    else if (whole === undefined)
      response.writeHead(HTTP_STATUS.notFound).end();
    else response.writeHead(HTTP_STATUS.ok).end(whole);
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const url = `http://${LOCALHOST}:${(server.address() as AddressInfo).port}`;
  return {
    url,
    put: (
      account: string,
      gist: string,
      text: string,
      file: string = IDENTITY_CLAIM.proofFile,
    ) => files.set(rawPath(account, gist, file), text),
    remove: (account: string, gist: string) => {
      for (const name of files.keys())
        if (name.startsWith(`/${account}/${gist}/`)) files.delete(name);
    },
    available: (value: boolean) => {
      available = value;
    },
    fetch: (input: string, init: RequestInit) =>
      fetch(new URL(new URL(input).pathname, url), init),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

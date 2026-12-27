import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { LOCALHOST } from '@gyblos/config';

export interface GenesisRpc {
  url: string;
  close(): Promise<void>;
}

export async function genesisRpc(
  genesis: string,
  answer: (method: string) => unknown = () => genesis,
): Promise<GenesisRpc> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const id =
        typeof body === 'object' && body !== null && 'id' in body
          ? body.id
          : null;
      const method =
        typeof body === 'object' &&
        body !== null &&
        'method' in body &&
        typeof body.method === 'string'
          ? body.method
          : '';
      response.setHeader('content-type', 'application/json');
      void Promise.resolve(answer(method)).then((result) =>
        response.end(JSON.stringify({ jsonrpc: '2.0', id, result })),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${LOCALHOST}:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

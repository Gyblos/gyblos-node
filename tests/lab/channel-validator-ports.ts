import { once } from 'node:events';
import { createServer } from 'node:net';

const rpcPort = 18859;
const host = '127.0.0.1';

async function listen(port: number) {
  const server = createServer((socket) => socket.destroy());
  server.listen({ host, port, exclusive: true });
  await once(server, 'listening');
  return server;
}

export async function validatorStartup() {
  await using resources = new AsyncDisposableStack();
  resources.use(await listen(rpcPort - 1));
  for (const port of [rpcPort, rpcPort + 1]) {
    const probe = await listen(port);
    await probe[Symbol.asyncDispose]();
  }
  const guard = resources.move();
  return {
    port: String(rpcPort),
    url: 'http://' + host + ':' + rpcPort,
    [Symbol.asyncDispose]: () => guard.disposeAsync(),
  };
}

import { once } from 'node:events';
import { createServer } from 'node:net';

const host = '127.0.0.1';

async function listen(port: number) {
  const server = createServer((socket) => socket.destroy());
  server.listen({ host, port, exclusive: true });
  await once(server, 'listening');
  return server;
}

export async function validatorStartup(alternate = false) {
  const rpcPort = alternate ? 28859 : 18859;
  await using resources = new AsyncDisposableStack();
  resources.use(await listen(rpcPort - 1));
  for (const port of [rpcPort, rpcPort + 1]) {
    const probe = await listen(port);
    await probe[Symbol.asyncDispose]();
  }
  const guard = resources.move();
  return {
    port: String(rpcPort),
    gossip: alternate ? '28661' : '18661',
    dynamic: alternate ? '28290-28490' : '18290-18490',
    faucet: alternate ? '28918' : '18918',
    url: 'http://' + host + ':' + rpcPort,
    [Symbol.asyncDispose]: () => guard.disposeAsync(),
  };
}

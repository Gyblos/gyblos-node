import { spawn } from 'node:child_process';
import { fstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { superviseTunnel, tunnelCode } from '@gyblos/buyer/gateway-tunnel';
import { connectorWorker } from '@gyblos/buyer/gateway-tunnel-connector';
import { TUNNEL_CODES } from '@gyblos/buyer/gateway-tunnel-constants';
import { launchConnector } from '@gyblos/node-app/buyer-tunnel-worker';
import { isMain } from '@gyblos/runtime/process';

async function main() {
  const [, , action, port, upstream] = process.argv;
  const home = process.env.GYBLOS_HOME;
  if (action === 'stub' && port && upstream) {
    let socket = false;
    try {
      socket = fstatSync(3).isSocket();
    } catch {}
    await writeFile(
      join(upstream, 'fixture-child'),
      JSON.stringify({
        pid: process.pid,
        guardian: process.ppid,
        metricsPort: Number(port),
        socket,
      }),
    );
    createServer((_request, response) =>
      response.end(String(process.ppid)),
    ).listen(Number(port), '127.0.0.1');
  } else if (action === 'buyer' && home) {
    process.exitCode = await connectorWorker(
      async () => process.execPath,
      (file, args, options) => {
        const metrics = args[args.indexOf('--metrics') + 1]!;
        return spawn(
          file,
          [
            '--import',
            import.meta.resolve('tsx'),
            process.argv[1]!,
            'stub',
            metrics.split(':')[1]!,
            home,
          ],
          options,
        );
      },
    );
  } else if (
    (action === 'supervise' || action === 'unconfirmed') &&
    port &&
    upstream
  ) {
    await superviseTunnel(
      {
        publicUrl: 'https://example.invalid',
        port: Number(port),
        upstreamPort: Number(upstream),
      },
      {
        environment: process.env,
        out: () => process.send?.('ready'),
        err: () => {},
      },
      action === 'supervise'
        ? launchConnector
        : () => ({
            exited: Promise.resolve(TUNNEL_CODES.EXIT),
            async stop() {
              throw new Error('synthetic cleanup failure');
            },
          }),
    ).catch((error: unknown) => {
      process.stderr.write(tunnelCode(error));
      process.exitCode = 1;
    });
  }
}
if (isMain(import.meta.url)) void main();

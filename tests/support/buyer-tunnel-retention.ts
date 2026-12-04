import { spawn } from 'node:child_process';
import { fstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { superviseTunnel } from '@gyblos/buyer/gateway-tunnel';
import { connectorWorker } from '@gyblos/buyer/gateway-tunnel-connector';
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
  } else if (action === 'supervise' && port && upstream) {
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
      launchConnector,
    );
  }
}
if (isMain(import.meta.url)) void main();

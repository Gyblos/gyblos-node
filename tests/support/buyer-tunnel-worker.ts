import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { connectorWorker } from '@gyblos/node-app/buyer-tunnel-connector';
import { isMain } from '@gyblos/runtime/process';

async function main() {
  const [action, home, rawPort] = process.argv.slice(2);
  if (action === 'stub' && home && rawPort) {
    const started = performance.now();
    const server = createServer((_req, res) => {
      res.writeHead(performance.now() - started > 2200 ? 200 : 503);
      res.end();
    });
    server.listen(Number(rawPort), '127.0.0.1');
    process.stdout.write('synthetic-output-canary');
    process.stderr.write('synthetic-error-canary');
    await writeFile(join(home, 'connector-pid'), String(process.pid));
    return;
  }
  if (!home) throw new Error('missing synthetic home');
  process.exitCode = await connectorWorker(
    async () => process.execPath,
    (file, args, options) => {
      const metrics = args.indexOf('--metrics');
      const port = args[metrics + 1]?.split(':')[1];
      if (
        !port ||
        options.env?.TUNNEL_TOKEN !== 'synthetic-connector-secret' ||
        args.includes('synthetic-connector-secret') ||
        options.stdio !== 'ignore'
      )
        throw new Error('connector contract');
      return spawn(
        file,
        [
          '--import',
          import.meta.resolve('tsx'),
          process.argv[1]!,
          'stub',
          home,
          port,
        ],
        options,
      );
    },
  );
}
if (isMain(import.meta.url)) void main();

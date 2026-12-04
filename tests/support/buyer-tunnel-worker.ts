import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { connectorWorker } from '@gyblos/buyer/gateway-tunnel-connector';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { ensurePrivateDirectory } from '@gyblos/runtime/private-file';
import { isMain } from '@gyblos/runtime/process';

async function main() {
  const [action, home, rawPort] = process.argv.slice(2);
  if (action === 'reply') {
    const { run } = await import('@gyblos/node-app/buyer-entry');
    await run(['tunnel', ...process.argv.slice(3)]);
    process.send?.('attempted');
    return;
  }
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
  if (action === 'bad-download') {
    process.exitCode = await connectorWorker(async () => {
      throw new Error('synthetic-download-diagnostic-canary');
    });
    return;
  }
  if (!home) throw new Error('missing synthetic home');
  await ensurePrivateDirectory(buyerTunnelLayout({ GYBLOS_HOME: home }).root);
  process.exitCode = await connectorWorker(
    async () => process.execPath,
    (file, args, options) => {
      const config = args[args.indexOf('--config') + 1];
      if (
        !config ||
        readFileSync(config, 'utf8').trim() !== '{}' ||
        args[args.indexOf('--loglevel') + 1] !== 'error'
      )
        throw new Error('connector configuration isolation');
      const metrics = args.indexOf('--metrics');
      const port = args[metrics + 1]?.split(':')[1];
      if (
        !port ||
        options.env?.TUNNEL_TOKEN !== 'synthetic-connector-secret' ||
        args.includes('synthetic-connector-secret') ||
        (process.platform === 'win32'
          ? options.stdio !== 'ignore'
          : !Array.isArray(options.stdio) ||
            options.stdio.slice(0, 3).some((stream) => stream !== 'ignore'))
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
        { ...options, stdio: 'ignore' },
      );
    },
  );
}
if (isMain(import.meta.url)) void main();

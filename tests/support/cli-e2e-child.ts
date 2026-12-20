import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

import { PORTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { trustAcceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { isMain } from '@gyblos/runtime';

import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';

const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];

function requestUrl(input: Parameters<typeof fetch>[0]) {
  if (input instanceof Request) return new URL(input.url);
  return new URL(String(input));
}

export function installCliE2eHooks() {
  const issuer = process.env[CLI_E2E_ENV.issuer];
  if (issuer) trustAcceptanceIssuer(issuer);
  const shim = new URL('./cli-e2e-endpoint.ts', import.meta.url).href;
  registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier === '@gyblos/transport-iroh/endpoint' &&
        context.parentURL !== shim
      )
        return { url: shim, shortCircuit: true };
      return next(specifier, context);
    },
  });
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (!LOOPBACK_HOSTS.includes(requestUrl(input).hostname)) {
      process.stderr.write(CLI_E2E.externalBlocked + '\n');
      throw new Error('External fetch forbidden in the CLI E2E.');
    }
    return original(input, init);
  };
  const port = process.env[CLI_E2E_ENV.buyerPort];
  if (port)
    Object.defineProperty(PORTS, 'buyerProxy', {
      value: Number(port),
      enumerable: true,
    });
  const clock = process.env[CLI_E2E_ENV.clock];
  if (clock) {
    const real = Date.now.bind(Date);
    let offset = 0;
    const refresh = () => {
      const value = Number(readFileSync(clock, 'utf8'));
      if (Number.isSafeInteger(value)) offset = value;
    };
    refresh();
    setInterval(refresh, CLI_E2E.pollMs).unref();
    Date.now = () => real() + offset;
  }
  const expiredCheckMs = process.env[CLI_E2E_ENV.expiredCheckMs];
  if (expiredCheckMs)
    Object.defineProperty(BATCH_SESSION_DEFAULTS, 'expiredCheckMs', {
      value: Number(expiredCheckMs),
      enumerable: true,
    });
  if (process.env[CLI_E2E_ENV.terminal] === '1')
    Object.defineProperty(process.stdin, 'isTTY', { value: true });
}

async function main() {
  installCliE2eHooks();
  const { run } = await import('@gyblos/node-app/entry');
  await run(process.argv.slice(2));
}

if (isMain(import.meta.url, process.argv[1])) await main();

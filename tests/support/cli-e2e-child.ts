import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { Connection } from '@number0/iroh';

import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';
import { BUYER_SELECTION_REFRESH } from '@gyblos/buyer/selection-refresh-constants';
import { PORTS, SELLER_DISCOVERY, SELLER_READINESS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { trustAcceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { VERIFY_GITHUB } from '@gyblos/node-app/constants';
import {
  SELLER_PUBLIC_RECORDS,
  TOKENIZER_ORIGIN,
} from '@gyblos/node/constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { isMain } from '@gyblos/runtime';
import { currentRequestTimer } from '@gyblos/runtime/request-timing';

import { cliE2eNow } from './cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';
import { installKillAtWrite } from './cli-e2e-kill-write';
import { chainReadMethods } from './cli-e2e-latency';
import { installCliE2eTokenizer } from './cli-e2e-tokenizer';
import { sampleEventLoop } from './concurrency-load/loop-sampler';

const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];

function requestUrl(input: Parameters<typeof fetch>[0]) {
  if (input instanceof Request) return new URL(input.url);
  return new URL(String(input));
}

function delayStreamOpens(ms: number) {
  const open = Connection.prototype.openBi;
  Object.defineProperty(Connection.prototype, 'openBi', {
    configurable: true,
    writable: true,
    value: async function openDelayed(this: Connection) {
      await delay(ms);
      return open.call(this);
    },
  });
}

export function installCliE2eHooks() {
  const issuer = process.env[CLI_E2E_ENV.issuer];
  if (issuer) trustAcceptanceIssuer(issuer);
  const shim = new URL('./cli-e2e-endpoint.ts', import.meta.url).href;
  const memory = new URL('./cli-e2e-memory.ts', import.meta.url).href;
  const refusals = new URL('./cli-e2e-refused-methods.ts', import.meta.url)
    .href;
  const noClipboard = new URL('./cli-e2e-no-clipboard.ts', import.meta.url)
    .href;
  const inflatedBill = new URL('./cli-e2e-inflated-bill.ts', import.meta.url)
    .href;
  registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier === '@gyblos/transport-iroh/endpoint' &&
        context.parentURL !== shim
      )
        return { url: shim, shortCircuit: true };
      if (
        specifier === '@gyblos/runtime/memory' &&
        context.parentURL !== memory
      )
        return { url: memory, shortCircuit: true };
      if (specifier === './cli-clipboard' && context.parentURL !== noClipboard)
        return { url: noClipboard, shortCircuit: true };
      if (
        process.env[CLI_E2E_ENV.refusedMethod] &&
        specifier === './seller-session-directory' &&
        context.parentURL !== refusals
      )
        return { url: refusals, shortCircuit: true };
      if (
        process.env[CLI_E2E_ENV.inflatedBill] &&
        specifier === './declared-usage' &&
        context.parentURL !== inflatedBill
      )
        return { url: inflatedBill, shortCircuit: true };
      return next(specifier, context);
    },
  });
  const tokenizer = installCliE2eTokenizer();
  const original = globalThis.fetch;
  const readLog = process.env[CLI_E2E_ENV.readLog];
  const chainReadMs = Number(process.env[CLI_E2E_ENV.chainReadMs] ?? 0);
  globalThis.fetch = async (input, init) => {
    const buyerAuth = process.env[CLI_E2E_ENV.buyerAuth];
    if (buyerAuth && requestUrl(input).origin === BUYER_AUTH_ORIGIN)
      return original(new URL(requestUrl(input).pathname, buyerAuth), init);
    const gists = process.env[CLI_E2E_ENV.gists];
    if (gists && requestUrl(input).origin === VERIFY_GITHUB.gistRawOrigin)
      return original(new URL(requestUrl(input).pathname, gists), init);
    if (tokenizer && requestUrl(input).origin === TOKENIZER_ORIGIN)
      return original(
        new URL(basename(requestUrl(input).pathname), tokenizer.url),
        init,
      );
    if (!LOOPBACK_HOSTS.includes(requestUrl(input).hostname)) {
      process.stderr.write(CLI_E2E.externalBlocked + '\n');
      throw new TypeError('External fetch forbidden in the CLI E2E.');
    }
    const methods =
      requestUrl(input).origin === process.env.GYBLOS_RPC_URL
        ? chainReadMethods(init?.body)
        : undefined;
    if (methods !== undefined) {
      if (readLog)
        appendFileSync(
          readLog,
          (currentRequestTimer() ? 'timed ' : 'untimed ') + methods + '\n',
        );
      if (chainReadMs > 0) await delay(chainReadMs);
    }
    return original(input, init);
  };
  const messageMs = Number(process.env[CLI_E2E_ENV.sellerMessageMs] ?? 0);
  if (messageMs > 0) delayStreamOpens(messageMs);
  const port = process.env[CLI_E2E_ENV.buyerPort];
  if (port)
    Object.defineProperty(PORTS, 'buyerProxy', {
      value: Number(port),
      enumerable: true,
    });
  const clock = process.env[CLI_E2E_ENV.clock];
  if (clock) Date.now = cliE2eNow(clock);
  const pollMs = process.env[CLI_E2E_ENV.pollMs];
  if (pollMs)
    Object.defineProperty(BATCH_SESSION_DEFAULTS, 'pollMs', {
      value: Number(pollMs),
      enumerable: true,
    });
  const channelRequests = process.env[CLI_E2E_ENV.channelRequests];
  if (channelRequests)
    Object.defineProperty(BATCH_SESSION_DEFAULTS, 'maxChannelRequests', {
      value: Number(channelRequests),
      enumerable: true,
    });
  const catalogMs = process.env[CLI_E2E_ENV.catalogMs];
  if (catalogMs)
    Object.defineProperty(SELLER_PUBLIC_RECORDS, 'catalogMs', {
      value: Number(catalogMs),
      enumerable: true,
    });
  const publishTickMs = process.env[CLI_E2E_ENV.publishTickMs];
  if (publishTickMs)
    Object.defineProperty(SELLER_DISCOVERY, 'tickMs', {
      value: Number(publishTickMs),
      enumerable: true,
    });
  const channelWindow = process.env[CLI_E2E_ENV.channelWindow];
  if (channelWindow)
    Object.assign(BUYER_CHANNEL_OBSERVATION, JSON.parse(channelWindow));
  const selectionRefreshMs = process.env[CLI_E2E_ENV.selectionRefreshMs];
  if (selectionRefreshMs)
    Object.defineProperty(BUYER_SELECTION_REFRESH, 'intervalMs', {
      value: Number(selectionRefreshMs),
      enumerable: true,
    });
  const expiredCheckMs = process.env[CLI_E2E_ENV.expiredCheckMs];
  if (expiredCheckMs)
    Object.defineProperty(BATCH_SESSION_DEFAULTS, 'expiredCheckMs', {
      value: Number(expiredCheckMs),
      enumerable: true,
    });
  const readinessTickMs = process.env[CLI_E2E_ENV.readinessTickMs];
  if (readinessTickMs)
    Object.defineProperty(SELLER_READINESS, 'tickMs', {
      value: Number(readinessTickMs),
      enumerable: true,
    });
  const loopFile = process.env[CLI_E2E_ENV.loopFile];
  if (loopFile)
    sampleEventLoop(loopFile, Number(process.env[CLI_E2E_ENV.loopMs]));
  if (process.env[CLI_E2E_ENV.terminal] === '1')
    Object.defineProperty(process.stdin, 'isTTY', { value: true });
  if (process.env[CLI_E2E_ENV.stderrTerminal] === '1')
    Object.defineProperty(process.stderr, 'isTTY', { value: true });
}

async function main() {
  installCliE2eHooks();
  const killWrite = process.env[CLI_E2E_ENV.killWrite];
  if (killWrite && process.argv[2] === P2P_ROLES.BUYER)
    installKillAtWrite(killWrite);
  const { run } = await import('@gyblos/node-app/entry');
  await run(process.argv.slice(2));
}

if (isMain(import.meta.url, process.argv[1])) await main();

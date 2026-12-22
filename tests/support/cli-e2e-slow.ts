import { ROUTES } from '@gyblos/config';

import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from './cli-e2e-host';
import { cliE2eStart } from './cli-e2e-process';
import { contractCompletion, type Completion } from './fake-openai';

export const CLI_E2E_SLOW = {
  landMs: 2_000,
  finalMs: 13_000,
  replyMs: 150,
  charge: 8n,
  deposit: 1_000_000n,
} as const;

type Host = CliE2eHost;
export type CliE2eBuyer = Awaited<ReturnType<Host['buyer']>>;
export type CliE2eSeller = Awaited<ReturnType<Host['seller']>>;

export function cliE2eSlow({ chain }: Host) {
  chain.landAfter(CLI_E2E_SLOW.landMs);
  chain.finalAfter(CLI_E2E_SLOW.finalMs);
  chain.replyAfter(CLI_E2E_SLOW.replyMs);
}

export async function cliE2eSlowHost(
  sellers = 1,
  options: { usdcAtomic?: bigint; extra?: Record<string, string> } = {},
) {
  const host = await cliE2eHost(options.extra);
  let completion: Completion = contractCompletion('ok');
  const paid: CliE2eSeller[] = [];
  for (let index = 0; index < sellers; index++)
    paid.push(
      await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        (response) => completion(response),
      ),
    );
  const buyer = await host.buyer(paid, undefined, {
    usdcAtomic: options.usdcAtomic,
  });
  const funded = await buyer.balance();
  const before = host.chain.sent().length;
  cliE2eSlow(host);
  return {
    host,
    paid,
    seller: paid[0]!,
    buyer,
    funded,
    answering: (next: Completion) => (completion = next),
    deposits: () => host.chain.sent().length - before,
  };
}
export type CliE2eSlowHost = Awaited<ReturnType<typeof cliE2eSlowHost>>;

const FORMATS = {
  chat: (content: string) => ({
    path: ROUTES.inference as string,
    body: { messages: [{ role: 'user', content }], max_tokens: 16 },
  }),
  responses: (content: string) => ({
    path: '/v1/responses',
    body: { input: content, max_output_tokens: 16 },
  }),
  messages: (content: string) => ({
    path: '/v1/messages',
    body: { messages: [{ role: 'user', content }], max_tokens: 16 },
  }),
} as const;
export type CliE2eFormat = keyof typeof FORMATS;

export async function cliE2ePost(
  buyer: CliE2eBuyer,
  format: CliE2eFormat,
  content: string,
  stream = false,
) {
  const { path, body } = FORMATS[format](content);
  const started = performance.now();
  const response = await fetch(buyer.url + path, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await buyer.token()}`,
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
    },
    signal: AbortSignal.timeout(290_000),
    body: JSON.stringify({ model: CLI_E2E_MODEL, stream, ...body }),
  });
  const text = await response.text();
  return {
    format,
    status: response.status,
    text,
    ms: Math.round(performance.now() - started),
  };
}

export function cliE2eChat(buyer: CliE2eBuyer, args: readonly string[] = []) {
  const chat = cliE2eStart(['buyer', 'chat', ...args], {
    cwd: buyer.home.root,
    env: buyer.env,
  });
  return {
    ...chat,
    say: (text: string) => chat.child.stdin.write(text + '\n'),
    prompted: async () =>
      /(: |> )$/.test(chat.stdout()) || /(: |> )$/.test(chat.stderr())
        ? true
        : undefined,
  };
}

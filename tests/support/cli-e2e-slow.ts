import { CLI_E2E_SLOW_PACE, slowChain } from './cli-e2e-chain-pace';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from './cli-e2e-host';
import { cliE2eStart } from './cli-e2e-process';

export const CLI_E2E_SLOW = {
  ...CLI_E2E_SLOW_PACE,
  charge: 8n,
  deposit: 1_000_000n,
} as const;

type CliE2eBuyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export function cliE2eSlow({ chain }: CliE2eHost) {
  slowChain(chain);
}

export async function cliE2eSlowHost(
  sellers = 1,
  usdcAtomic?: bigint,
  extra?: Readonly<Record<string, string>>,
) {
  const host = await cliE2eHost(extra);
  const paid = [];
  for (let index = 0; index < sellers; index++)
    paid.push(await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW));
  const buyer = await host.buyer(paid, undefined, { usdcAtomic });
  const funded = await buyer.balance();
  const before = host.chain.sent().length;
  cliE2eSlow(host);
  return {
    host,
    paid,
    buyer,
    funded,
    deposits: () => host.chain.sent().length - before,
  };
}

export function cliE2eChat(buyer: CliE2eBuyer) {
  const chat = cliE2eStart(['buyer', 'chat'], {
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

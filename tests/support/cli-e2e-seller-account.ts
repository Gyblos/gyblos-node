import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { FILE_MODES, LOCALHOST, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { createMemoryGithubClaimStore } from '@gyblos/discovery-index/github-claim-store';
import { createMemorySellerProfileStore } from '@gyblos/discovery-index/profile-store';
import { createMemoryRegistrationStore } from '@gyblos/discovery-index/registration-store';
import { identityRegistry } from '@gyblos/identity/registry';
import { readRegistryIdentity } from '@gyblos/identity/resolution';
import { createIdentityResolutionRpc } from '@gyblos/identity/resolution-rpc';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { parseRoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E_ENV } from './cli-e2e-constants';
import { cliE2eGists } from './cli-e2e-gists';
import { cliE2eEnvironment, cliE2eRun, cliE2eStart } from './cli-e2e-process';
import { cliE2eRegistrationChain } from './cli-e2e-registration';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eSellerConfig,
  type CliE2eOffer,
} from './cli-e2e-setup';
import {
  contractCompletion,
  startFakeOpenAi,
  type Completion,
  type listing,
} from './fake-openai';
import { httpMultiIndex } from './http-multiseller-index';

export interface CliE2eAccountOptions {
  network?: SolanaNetwork;
  offer?: CliE2eOffer;
  setup?: boolean;
  completion?: Completion;
  models?: ReturnType<typeof listing>;
}

export interface CliE2eAccountRun {
  answers?: readonly string[];
  env?: Readonly<Record<string, string>>;
}

export async function cliE2eSellerAccount(options: CliE2eAccountOptions = {}) {
  const network = options.network ?? SOLANA_NETWORKS.MAINNET;
  const chain = solanaChain(network);
  const registry = identityRegistry(chain);
  const home = await createAcceptanceWorkspace();
  const rpc = await cliE2eRegistrationChain(registry);
  const gists = await cliE2eGists();
  const engine = await startFakeOpenAi(
    options.completion ?? contractCompletion('ok'),
    options.models,
  );
  const reader = createIdentityResolutionRpc(rpc.indexUrl);
  const registrations = createMemoryRegistrationStore();
  const index = await httpMultiIndex(network, Date.now, {
    registrations,
    registry: {
      lookup: (nodeId) => readRegistryIdentity(reader, nodeId, { registry }),
    },
    claims: createMemoryGithubClaimStore(),
    gistFetch: gists.fetch,
    profiles: createMemorySellerProfileStore(),
  });
  const programs = join(home.root, 'programs');
  await mkdir(programs);
  const configPath = join(home.root, 'config.toml');
  const env = cliE2eEnvironment({
    ...home.environment,
    HOME: home.root,
    PATH: programs,
    GYBLOS_CONFIG: configPath,
    GYBLOS_RPC_URL: rpc.url,
    [CLI_E2E_ENV.gists]: gists.url,
  });
  const configText = cliE2eSellerConfig(
    network,
    index.baseUrl,
    engine.base,
    options.offer ?? CLI_E2E_OFFERS.FREE,
    CLI_E2E_PRICES.LOW,
  );
  const writeConfig = (text: string) =>
    writeFile(configPath, text, { mode: FILE_MODES.privateFile });
  await writeConfig(configText);
  const run = (args: readonly string[], use: CliE2eAccountRun = {}) =>
    cliE2eRun(args, {
      cwd: home.root,
      env: {
        ...env,
        ...(use.answers ? { [CLI_E2E_ENV.terminal]: '1' } : {}),
        ...use.env,
      },
      answers: use.answers,
    });
  const role = async () => {
    const saved = parseRoleConfig(
      JSON.parse(
        await readFile(
          rolePathIn(home.environment, P2P_ROLES.SELLER, ROLE_FILES.roleConfig),
          'utf8',
        ),
      ),
    );
    assert.ok(saved.role === P2P_ROLES.SELLER);
    return saved;
  };
  if (options.setup !== false) {
    const setup = await run([
      'setup',
      '--role',
      P2P_ROLES.SELLER,
      '--mint',
      chain.usdc,
    ]);
    assert.equal(setup.code, 0, setup.stderr);
    rpc.confirms(await role(), home.environment);
  }
  return {
    home,
    network,
    env,
    configPath,
    configText,
    writeConfig,
    role,
    rpc,
    gists,
    engine,
    index,
    registrations,
    run,
    start: (args: readonly string[], use: CliE2eAccountRun = {}) =>
      cliE2eStart(args, {
        cwd: home.root,
        env: {
          ...env,
          ...(use.answers ? { [CLI_E2E_ENV.terminal]: '1' } : {}),
          ...use.env,
        },
        answers: use.answers,
      }),
    async program(name: string, script: string) {
      const path = join(programs, name);
      await writeFile(path, script);
      await chmod(path, FILE_MODES.privateDirectory);
    },
    file: (name: string) => readFile(join(home.root, name), 'utf8'),
    unreachable: `http://${LOCALHOST}:9`,
    async close() {
      for (const close of [
        engine.close,
        gists.close,
        index.close,
        rpc.close,
        home.close,
      ])
        await close();
    },
  };
}
export type CliE2eSellerAccount = Awaited<
  ReturnType<typeof cliE2eSellerAccount>
>;

export async function withCliE2eSellerAccount(
  use: (seller: CliE2eSellerAccount) => Promise<void>,
  options?: CliE2eAccountOptions,
) {
  const seller = await cliE2eSellerAccount(options);
  try {
    await use(seller);
  } finally {
    await seller.close();
  }
}

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import {
  DEVNET,
  DEVNET_RPC_URL,
  DEVNET_USDC,
  DISCOVERY_INDEX_URLS,
  FILE_MODES,
  ROLE_DIRECTORIES,
  ROLE_FILES,
  ROLE_KEY_FILES,
  SOLANA_NETWORKS,
} from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import {
  DATA_RETENTION,
  MODEL_IDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import { devnetTestWalletBytes } from './devnet-test-wallet';

export const TEST_HOME = join(homedir(), '.gyblos-opencode-e2e');
const SETUP_TIMEOUT_MS = 120_000;
const TOKEN_WAIT_MS = 60_000;
const TOKEN_POLL_MS = 500;
const MAX_OUTPUT_TOKENS = 4096;

function selectionDocument() {
  return {
    request: {
      selection: {
        modelId: MODEL_IDS.QWEN3_0_6B,
        variant: null,
        quantization: 'Q4_K_M',
      },
      reasoning: REASONING_LEVELS.OFF,
      lowestReasoning: null,
      network: DEVNET,
      asset: DEVNET_USDC,
      maxTokens: MAX_OUTPUT_TOKENS,
      maxAtomic: '10000',
      priceCeilings: {
        inputAtomicPerMtok: '52000',
        outputAtomicPerMtok: '208000',
      },
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [DATA_RETENTION.NONE],
    },
    sellers: [],
    discovery: {
      baseUrl: DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
      open: true,
      paidAuto: true,
    },
    identity: {
      rpcUrl: DEVNET_RPC_URL,
    },
    session: BUYER_SESSION_DEFAULT_POLICY,
  };
}

async function writeOnce(path: string, text: string, mode?: number) {
  try {
    await writeFile(path, text, { flag: 'wx', mode });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

async function runStep(arguments_: readonly string[], home: string) {
  const child = spawn(process.execPath, arguments_, {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, GYBLOS_HOME: home },
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), SETUP_TIMEOUT_MS);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  if (code !== 0)
    throw new Error('provisioning step failed: ' + arguments_.join(' '));
}

export async function provisionTestHome(home: string) {
  const buyerDirectory = join(home, ROLE_DIRECTORIES.buyer);
  const ready = await readFile(
    join(buyerDirectory, ROLE_FILES.roleConfig),
    'utf8',
  )
    .then(() => true)
    .catch(() => false);
  if (ready) return;
  await mkdir(buyerDirectory, {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  await writeOnce(
    join(buyerDirectory, ROLE_KEY_FILES.buyer),
    JSON.stringify([...devnetTestWalletBytes()]),
    FILE_MODES.privateFile,
  );
  await writeOnce(
    join(buyerDirectory, ROLE_FILES.buyerConfig),
    serializeBuyerConfigDocument(selectionDocument()),
  );
  const bin = ['--import', 'tsx', 'apps/node/src/bin.ts'];
  await runStep(
    [...bin, 'setup', '--role', 'buyer', '--mint', DEVNET_USDC],
    home,
  );
  await runStep([...bin, 'buyer', 'setup'], home);
  console.log('test buyer home provisioned at ' + home);
}

export async function readOperatorToken(home: string) {
  const path = join(home, ROLE_DIRECTORIES.buyer, PAID_BUYER.tokenFile);
  const deadline = Date.now() + TOKEN_WAIT_MS;
  for (;;) {
    try {
      return (await readFile(path, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (Date.now() > deadline) throw new Error('buyer never wrote api-token');
      await new Promise((resolve) => setTimeout(resolve, TOKEN_POLL_MS));
    }
  }
}

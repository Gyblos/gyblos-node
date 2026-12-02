import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DEVNET_USDC } from '@gyblos/config';

import { devnetTestWalletBytes } from './devnet-test-wallet';

export const TEST_HOME = join(homedir(), '.gyblos-opencode-e2e');
const PRIVATE_FILE = 0o600;
const PRIVATE_DIRECTORY = 0o700;
const SETUP_TIMEOUT_MS = 120_000;
const TOKEN_WAIT_MS = 60_000;
const TOKEN_POLL_MS = 500;
const MAX_OUTPUT_TOKENS = 4096;
const SESSION_LIFETIME_MS = 3_600_000;
const JSON_INDENT = 2;

function selectionDocument() {
  return {
    request: {
      selection: {
        modelId: 'qwen3-0.6b',
        variant: null,
        quantization: 'Q4_K_M',
      },
      reasoning: 'off',
      lowestReasoning: null,
      network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
      asset: DEVNET_USDC,
      maxTokens: MAX_OUTPUT_TOKENS,
      maxAtomic: '10000',
      priceCeilings: {
        inputAtomicPerMtok: '52000',
        outputAtomicPerMtok: '208000',
      },
      minimumBadge: 'declared-usage',
      retention: ['none'],
    },
    sellers: [],
    discovery: {
      baseUrl: 'https://discovery.gyblos.com/v1',
      open: true,
      paidAuto: true,
    },
    identity: {
      rpcUrl: 'https://api.devnet.solana.com',
    },
    session: {
      depositAtomic: '1000000',
      lifetimeMs: SESSION_LIFETIME_MS,
    },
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
  const buyerDirectory = join(home, 'buyer');
  const ready = await readFile(join(buyerDirectory, 'role.json'), 'utf8')
    .then(() => true)
    .catch(() => false);
  if (ready) return;
  await mkdir(buyerDirectory, { recursive: true, mode: PRIVATE_DIRECTORY });
  await writeOnce(
    join(buyerDirectory, 'buyer.json'),
    JSON.stringify([...devnetTestWalletBytes()]),
    PRIVATE_FILE,
  );
  await writeOnce(
    join(buyerDirectory, 'selection.json'),
    JSON.stringify(selectionDocument(), null, JSON_INDENT),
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
  const path = join(home, 'buyer', 'api-token');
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

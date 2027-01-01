import { createInterface, type Interface } from 'node:readline/promises';

import type { HomeEnvironment } from '@gyblos/config/home';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import type { GenesisReader } from '@gyblos/node/chain-payments';
import type { DoctorProbes } from '@gyblos/node/seller-doctor';

import type { Prompt } from './cli-init';
import type { FundsWait } from './cli-register';
import type { ServiceSystem } from './cli-service';
import type { StatusSystem } from './status-system';
import type { VerifyOptions } from './verify-github-index';

export interface CliContext {
  env: HomeEnvironment;
  stdout: (text: string) => void;
  writeAll?: (text: string) => void | Promise<void>;
  stderr: (text: string) => void;
  cwd?: string;
  doctor?: DoctorProbes;
  service?: ServiceSystem;
  prompt?: Prompt;
  status?: StatusSystem;
  fetch?: DiscoveryFetch;
  registerIdentity?: () => Promise<boolean>;
  waitForFunds?: FundsWait;
  interrupt?: AbortSignal;
  genesis?: GenesisReader;
  verify?: VerifyOptions;
  json?: boolean;
}

export function terminalPrompt() {
  let terminal: Interface | undefined;
  const cancel = new AbortController();
  return {
    prompt: (question: string) => {
      if (!terminal) {
        terminal = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        terminal.on('SIGINT', () => cancel.abort());
        terminal.on('close', () => cancel.abort());
      }
      return terminal.question(question, { signal: cancel.signal });
    },
    close: () => terminal?.close(),
    signal: cancel.signal,
  };
}

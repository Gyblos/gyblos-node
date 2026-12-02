import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { runCli } from '../apps/node/src/cli';
import { REGISTER_ERRORS } from '../apps/node/src/constants';
import { withHome } from './support/status-fixture';

const MAINNET_CONFIG =
  'version = 1\n[node]\nnetwork = "mainnet"\n[[offers]]\nmodel = "qwen3:0.6b"\nreasoning = ["off"]\nengine = { kind = "ollama", url = "http://127.0.0.1:11434/" }\nfree = { daily_token_cap = 20000, per_buyer_cap = 2000 }\n';

void test('seller register: a mainnet seller is refused before the index or any on-chain step', () =>
  withHome(async (home) => {
    await writeFile(join(home.root, 'config.toml'), MAINNET_CONFIG);
    let fetched = 0;
    let registered = 0;
    let stderr = '';
    const code = await runCli(['seller', 'register'], {
      env: {
        GYBLOS_HOME: home.home,
        GYBLOS_INVITE: 'gyb_abcdefghijklmnopqrstuvwxyz',
      },
      cwd: home.root,
      stdout: () => {},
      stderr: (text) => {
        stderr += text;
      },
      prompt: async () => 'yes',
      registerIdentity: async () => {
        registered++;
        return true;
      },
      fetch: async () => {
        fetched++;
        throw new Error('no network in this test');
      },
    });
    assert.equal(code, 1);
    assert.match(stderr, new RegExp(REGISTER_ERRORS.MAINNET_NOT_OPEN));
    assert.equal(fetched, 0);
    assert.equal(registered, 0);
  }));

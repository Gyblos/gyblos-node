import assert from 'node:assert/strict';
import { readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import {
  AGENT_TOOLS,
  agentFilePath,
  profileNames,
} from '@gyblos/node/agent-setup';
import { AGENT_SETUP } from '@gyblos/node/agent-setup-constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'buyer agent pi --write leaves an unchanged tool file as it is, with the same inode, on rerun',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const command = ['buyer', 'agent', AGENT_TOOLS.PI, '--write'];
      const first = await buyer.run(command);
      assert.equal(first.code, 0, first.stderr);
      const file = agentFilePath(AGENT_TOOLS.PI, buyer.home.root, {});
      const before = await stat(file);
      const second = await buyer.run(command);
      assert.equal(second.code, 0, second.stderr);
      assert.equal((await stat(file)).ino, before.ino);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent codex --write writes a profile for the served model and no default profile',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const result = await buyer.run([
        'buyer',
        'agent',
        AGENT_TOOLS.CODEX,
        '--write',
      ]);
      assert.equal(result.code, 0, result.stderr);
      const codexHome = join(buyer.home.root, '.codex');
      const [name] = profileNames([{ id: CLI_E2E_MODEL, maxOutputTokens: 1 }]);
      const file = `${name}${AGENT_SETUP.codexProfileSuffix}`;
      const profiles = (await readdir(codexHome)).filter((entry) =>
        entry.endsWith(AGENT_SETUP.codexProfileSuffix),
      );
      assert.ok(profiles.includes(file));
      assert.equal(
        profiles.includes(
          `${AGENT_SETUP.provider}${AGENT_SETUP.codexProfileSuffix}`,
        ),
        false,
      );
      assert.ok(
        (await readFile(join(codexHome, file), 'utf8')).includes(
          `\nmodel = "${CLI_E2E_MODEL}"\n`,
        ),
      );
      assert.match(
        result.stdout,
        /Run `codex --profile gyblos-<model>` with the model you want\.\n$/,
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent codex --write removes an unedited default profile from an earlier release and says why',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const command = ['buyer', 'agent', AGENT_TOOLS.CODEX, '--write'];
      const first = await buyer.run(command);
      assert.equal(first.code, 0, first.stderr);
      const codexHome = join(buyer.home.root, '.codex');
      const [name] = profileNames([{ id: CLI_E2E_MODEL, maxOutputTokens: 1 }]);
      const suffix = AGENT_SETUP.codexProfileSuffix;
      await rename(
        join(codexHome, `${name}${suffix}`),
        join(codexHome, `${AGENT_SETUP.provider}${suffix}`),
      );
      const second = await buyer.run(command);
      assert.equal(second.code, 0, second.stderr);
      const removed = join(codexHome, `${AGENT_SETUP.provider}${suffix}`);
      assert.ok(
        second.stdout.includes(
          `Removed ${removed} (no longer generated for this endpoint).\n`,
        ),
        second.stdout,
      );
      await assert.rejects(stat(removed), /ENOENT/);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent opencode --write names no model: the user picks one in OpenCode',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const result = await buyer.run([
        'buyer',
        'agent',
        AGENT_TOOLS.OPENCODE,
        '--write',
      ]);
      assert.equal(result.code, 0, result.stderr);
      const file = agentFilePath(AGENT_TOOLS.OPENCODE, buyer.home.root, {});
      const config = JSON.parse(await readFile(file, 'utf8')) as Record<
        string,
        unknown
      >;
      assert.equal(config.model, undefined);
      assert.match(result.stdout, /pick a gyblos model with \/models\.\n$/);
    } finally {
      await host.close();
    }
  },
);

void test(
  'buyer agent claude takes the context size of the seller from the running buyer, and says what is missing when it is stopped',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const command = ['buyer', 'agent', AGENT_TOOLS.CLAUDE_CODE];
      await buyer.start();
      await cliE2eUntil(
        async () => {
          const response = await fetch(buyer.url + CHAT_ROUTES.models, {
            headers: {
              authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
            },
          });
          return (
            (await response.text()).includes('"context_length"') || undefined
          );
        },
        () => buyer.current().finished()?.stderr,
        'the context size of the seller',
      );
      const running = await buyer.run(command);
      const json = await buyer.run([...command, '--json']);
      const chosen = await buyer.run([...command, '--context', '20000']);
      assert.equal((await buyer.current().stop()).code, 0);
      assert.deepEqual([running.code, running.stderr], [0, '']);
      assert.match(
        running.stdout,
        new RegExp(
          `^export CLAUDE_CODE_MAX_CONTEXT_TOKENS=${CLI_E2E_CONTEXT_TOKENS}$`,
          'm',
        ),
      );
      const { data } = JSON.parse(json.stdout) as {
        data: { models: { id: string; contextTokens?: number }[] };
      };
      assert.deepEqual(
        data.models.map(({ id, contextTokens }) => [id, contextTokens]),
        [[CLI_E2E_MODEL, CLI_E2E_CONTEXT_TOKENS]],
      );
      assert.match(
        chosen.stdout,
        /^export CLAUDE_CODE_MAX_CONTEXT_TOKENS=20000$/m,
      );
      assert.equal(chosen.stderr, '');

      const stopped = await buyer.run(command);
      assert.equal(stopped.code, 0);
      assert.match(
        stopped.stdout,
        /^export CLAUDE_CODE_MAX_CONTEXT_TOKENS=8192$/m,
      );
      assert.equal(
        stopped.stderr,
        'The context size of the sellers is not known, so this uses 8192 tokens. Run this command again while the buyer is running (`gyblos buyer start`), or pass --context <tokens>.\n' +
          'Claude Code needs a model with at least 16384 tokens of context: with less it answers "Prompt is too long" to everything.\n',
      );
      assert.equal(seller.generations(), 0);
    } finally {
      await host.close();
    }
  },
);

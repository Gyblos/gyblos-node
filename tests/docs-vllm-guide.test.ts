import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FREE_OUTPUT_TOKENS, MAINNET_USDC } from '@gyblos/config';
import { MODEL } from '@gyblos/engine-ollama/model';
import { runCli } from '@gyblos/node-app/cli';
import {
  INIT_ERRORS,
  REGISTER_ERRORS,
  SERVICE_ERRORS,
  STATUS_RESULTS,
} from '@gyblos/node-app/constants';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string) => readFile(join(ROOT, path), 'utf8');

const VLLM_PAGES = ['vllm.mdx', 'vllm.es.mdx'] as const;

void test('docs: the vLLM guide configures an offer that the seller accepts', async () => {
  for (const page of VLLM_PAGES) {
    const text = await read(`apps/docs/content/docs/sellers/${page}`);
    const command = /```sh\n(gyblos seller init [\s\S]*?)```/.exec(text)?.[1];
    assert.ok(command, page);
    const args = command.replaceAll('\\\n', ' ').trim().split(/\s+/).slice(1);
    const root = await mkdtemp(join(tmpdir(), 'gyblos-docs-vllm-'));
    try {
      const code = await runCli(args, {
        env: { GYBLOS_PACKAGED: '1', HOME: root },
        cwd: root,
        stdout: () => {},
        stderr: () => {},
      });
      assert.equal(code, 0, page);
      const written = await readFile(join(root, '.gyblos/config.toml'), 'utf8');
      const offer = written.slice(written.indexOf('[[offers]]'));
      const engine = /^engine = .+$/m.exec(offer)?.[0];
      const free = /^free = .+$/m.exec(offer)?.[0];
      assert.ok(engine && free, page);
      const thinking = engine.replace(' }', ', thinking = "chat_template" }');
      assert.ok(text.includes(`\`\`\`toml\n${thinking}\n\`\`\``), page);
      const terms = [...text.matchAll(/^(?:free|price) = .+$/gm)].map(
        ([line]) => line,
      );
      const kinds = [free, ...terms].map((line) => {
        const result = parseNodeConfig(
          written.replace(engine, thinking).replace(free, line),
        );
        assert.ok(result.ok, `${page}: ${JSON.stringify(result)}`);
        return sellerSettings(result.config, {}, { paidSelling: true })
          .offers[0]?.offer.kind;
      });
      assert.deepEqual(kinds, ['free', 'paid', 'free'], page);
      const longest = /max_output_tokens = (\d+)/.exec(text)?.[1];
      assert.ok(Number(longest) >= FREE_OUTPUT_TOKENS.default, page);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

void test('docs: the vLLM guide quotes the commands, output and codes of the seller', async () => {
  const owners = [
    [
      'on Solana mainnet, paying real SOL? (yes/no): ',
      'apps/node/src/cli-register-identity.ts',
    ],
    ['SELLER_MEMORY_HEADROOM', 'packages/node/src/constants.ts'],
    ['TOKENIZER_UNAVAILABLE', 'packages/node/src/constants.ts'],
    ['CGROUP_V2_REQUIRED', 'packages/node/src/constants.ts'],
    ['ROLE_MISSING', 'packages/node/src/constants.ts'],
    ['INSECURE_URL', 'packages/node/src/constants.ts'],
    ['SELLER_OFFER_ENGINE_UNSUPPORTED', 'packages/node/src/constants.ts'],
    ['SELLER_OFFER_API_KEY_MISSING', 'packages/node/src/constants.ts'],
    ['REASONING_NEEDS_THINKING', 'packages/node/src/constants.ts'],
    ['FEE_PAYER_UNFUNDED', 'packages/node/src/constants.ts'],
    ['FEE_PAYER_RENT', 'packages/node/src/constants.ts'],
    ['ENGINE_UNAVAILABLE', 'packages/protocol/src/constants.ts'],
    ['ENGINE_INVALID_RESPONSE', 'packages/protocol/src/constants.ts'],
    [
      'DISCOVERY_PUBLISH_NOT_ALLOWED',
      'packages/discovery-http/src/constants.ts',
    ],
  ] as const;
  const quoted = [
    ...owners.map(([text]) => text.trim()),
    INIT_ERRORS.FILE_EXISTS,
    INIT_ERRORS.CONFIG_INVALID,
    REGISTER_ERRORS.CANCELLED,
    SERVICE_ERRORS.ROOT_REFUSED,
    SERVICE_ERRORS.EPHEMERAL_INSTALL,
    SERVICE_ERRORS.ALREADY_INSTALLED,
    SERVICE_ERRORS.COMMAND_FAILED,
    `Quantization [${MODEL.quantization}] (- to clear):`,
    `--mint ${MAINNET_USDC}`,
    STATUS_RESULTS.WAITING,
  ];
  for (const [text, source] of owners)
    assert.match(
      (await read(source)).replaceAll(text, '<quoted>'),
      /['"`][^'"`\n]*<quoted>/,
      `${source}: ${text}`,
    );
  let help = '';
  const collect = (text: string) => {
    help += text;
  };
  await runCli(['--help'], {
    env: { GYBLOS_PACKAGED: '1' },
    cwd: ROOT,
    stdout: collect,
    stderr: collect,
  });
  for (const page of VLLM_PAGES) {
    const text = await read(`apps/docs/content/docs/sellers/${page}`);
    for (const value of quoted)
      assert.ok(text.includes(value), `${page}: ${value}`);
    const shell = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].map((block) =>
      block[1]!.replaceAll('\\\n', ' ').trim(),
    );
    for (const command of shell.filter((line) => !line.startsWith('for ')))
      assert.ok(!command.includes('\n'), `${page}: one command per block`);
    for (const command of shell) {
      const verb = /^gyblos ((?!buyer )[a-z]+(?: [a-z]+)*)/.exec(command)?.[1];
      if (verb)
        assert.ok(
          help.replace('rpc [set|reset]', 'rpc set').includes(`gyblos ${verb}`),
          `${page}: gyblos ${verb}`,
        );
    }
  }
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { scriptedEngine } from '../support/coding-agents/engine';
import { loopbackMissing } from '../support/coding-agents/loopback';
import { REAL_MODES, realSession } from '../support/coding-agents/real/session';
import { BERTHS } from '../support/coding-agents/real/task';
import { agentMissing, CODING_AGENTS } from '../support/coding-agents/tools';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const KEY = `sk-synthetic-${randomUUID()}`;
const BERTHS_FILE = `export const BERTHS = [
${BERTHS.map((row) => `  ${JSON.stringify(row)},`).join('\n')}
];
export const berthByCode = (code) => BERTHS.find((row) => row[0] === code);
export const longestBerth = (depth) => {
  const deep = BERTHS.filter((row) => row[2] >= depth);
  const most = Math.max(...deep.map((row) => row[1]));
  return deep.find((row) => row[1] === most);
};
`;
const COMMANDS = [
  'npm test; cat src/*.ts docs/berths.md | head -40',
  "sed -i.old 's/return end - start;/return (end - start + 1440) % 1440;/' src/clock.ts && rm src/clock.ts.old",
  `cat > src/berths.ts <<'END'\n${BERTHS_FILE}END`,
  'npm test',
];

const { codex } = CODING_AGENTS;

void test(
  'the check mode does the real task with Codex, a synthetic key and a scripted provider',
  {
    skip:
      NATIVE_CAPABILITY.transportSkip ||
      loopbackMissing() ||
      agentMissing(codex),
    timeout: 300_000,
  },
  async (t) => {
    const folder = await mkdtemp('/tmp/gyblos-real-results-');
    t.after(() => rm(folder, { recursive: true, force: true }));
    const keyFile = join(folder, 'synthetic.env');
    await writeFile(keyFile, `OPENROUTER_API_KEY=${KEY}\n`, { mode: 0o600 });
    const upstream = await scriptedEngine(
      { script: (step) => COMMANDS[step - 1] },
      () => upstream.calls.length,
    );
    t.after(upstream.close);
    const results = join(folder, 'results');
    const keys: (string | null)[] = [];
    const said: string[] = [];
    const passed = await realSession({
      mode: REAL_MODES.CHECK,
      keyFile,
      results,
      signal: new AbortController().signal,
      say: (line) => said.push(line),
      request: (url, init) => {
        keys.push(new Headers(init?.headers).get('authorization'));
        return String(url).endsWith('/key')
          ? Promise.resolve(
              Response.json({ data: { limit: 5, limit_remaining: 5 } }),
            )
          : fetch(`${upstream.base}/chat/completions`, init);
      },
    });
    t.diagnostic(said.join('\n'));
    const saved = await Promise.all(
      (await readdir(results, { recursive: true }))
        .filter((name) => /\.\w+$/.test(name))
        .map((name) => readFile(join(results, name), 'utf8')),
    );
    const everything = [...said, ...saved].join('\n');
    assert.ok(passed, everything.slice(0, 6000));
    assert.match(said.join('\n'), /PASS .* 5 steps /);
    if (process.platform === 'darwin')
      assert.match(
        said.join('\n'),
        /1 of 1 runs passed, 1 with correct work\./,
      );
    assert.deepEqual([...new Set(keys)], [`Bearer ${KEY}`]);
    assert.equal(keys.length, COMMANDS.length + 2);
    assert.ok(!everything.includes(KEY));
  },
);

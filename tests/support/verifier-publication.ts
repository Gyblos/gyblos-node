import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { CHALLENGE_SET } from '@gyblos/model-verifier/challenge-set';
import { probePoolDigest } from '@gyblos/model-verifier/probes';

import { referenceGenerate } from './verifier-reference';

export async function withVerifier(
  t: TestContext,
  run: (
    parent: string,
    verify: (out: string) => Promise<number>,
    stderr: (fromLast?: number) => readonly unknown[] | undefined,
    fetchCalls: () => number,
  ) => Promise<void>,
) {
  const { main } = await import('@gyblos/model-verifier/main');
  const home = await mkdtemp(join(tmpdir(), 'gyblos-verifier-publication-'));
  const previousHome = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  const requests = t.mock.method(
    globalThis,
    'fetch',
    (input: Parameters<typeof fetch>[0]) =>
      Promise.resolve(
        String(input).endsWith('/api/generate')
          ? Response.json(
              referenceGenerate(
                Array.from(
                  { length: CHALLENGE_SET.rule.topLogprobs },
                  (_, index) => ({
                    token: index === 0 ? ' scored' : ` token${index}`,
                    logprob: -0.1,
                  }),
                ),
              ),
            )
          : Response.json({
              models: [{ name: 'qwen3:1.7b', digest: 'cd'.repeat(32) }],
            }),
      ),
  );
  t.mock.method(console, 'log', () => {});
  const stderr = t.mock.method(console, 'error', () => {});
  try {
    const input = join(home, 'seller.json');
    await writeFile(
      input,
      JSON.stringify({
        owner: '2nc4a8RxZMdWMMyBxAeKcT22HpAs5c3zgSTXnvYZ2L9S',
        nodeId: 'ab'.repeat(32),
        relayUrl: null,
        directAddresses: ['127.0.0.1:4433'],
      }),
    );
    await run(
      join(home, 'results'),
      (out) =>
        main([
          'verify',
          '--seller',
          input,
          '--model',
          'qwen3-1.7b',
          '--out',
          out,
        ]),
      (fromLast = 1) => stderr.mock.calls.at(-fromLast)?.arguments,
      () => requests.mock.calls.length,
    );
  } finally {
    if (previousHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
}

export async function writeScreenFixtures(home: string) {
  const files: string[] = [];
  const references = [];
  for (const [modelId, digit, answer] of [
    ['qwen3-0.6b', 'a', 'cat'],
    ['qwen3-1.7b', 'b', 'fox'],
  ] as const) {
    const path = join(home, modelId);
    const panel = {
      poolDigest: probePoolDigest(),
      modelId,
      tag: modelId.replace('qwen3-', 'qwen3:'),
      digest: digit.repeat(64),
      quantization: 'q4_k_m',
      thinking: false,
      temperature: 0,
      rounds: Array.from({ length: 24 }, () =>
        Array.from({ length: 12 }, () => answer),
      ),
    };
    await writeFile(path, JSON.stringify(panel), { mode: 0o600 });
    references.push({
      ...panel,
      rounds: [
        ...panel.rounds.slice(0, 5),
        ...Array.from({ length: 64 }, () =>
          Array.from({ length: 4 }, () => answer),
        ),
      ],
    });
    files.push(path);
  }
  const panelFile = join(home, 'panel.json');
  await writeFile(
    panelFile,
    JSON.stringify({
      modelId: 'qwen3-0.6b',
      probes: [0, 1, 2, 3],
      profiles: references,
    }),
    { mode: 0o600 },
  );
  return { files, panelFile };
}

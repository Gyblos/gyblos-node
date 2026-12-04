import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { CHALLENGE_SET } from '@gyblos/model-verifier/challenge-set';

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

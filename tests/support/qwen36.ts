import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { zstdDecompressSync } from 'node:zlib';

import { MODEL_IDS } from '@gyblos/protocol/constants';
import { pinnedTokenizer } from '@gyblos/protocol/models';

const fixture = (name: string) =>
  new URL(`../fixtures/qwen36-${name}`, import.meta.url);

export async function qwen36() {
  const pin = pinnedTokenizer(MODEL_IDS.QWEN3_6_35B_A3B);
  assert.ok(pin);
  return {
    pin,
    vectors: JSON.parse(
      await readFile(fixture('chat-template-vectors.json'), 'utf8'),
    ),
    artifacts: {
      tokenizer: zstdDecompressSync(
        await readFile(fixture('tokenizer.json.zst')),
      ).toString('utf8'),
      config: await readFile(fixture('tokenizer-config.json'), 'utf8'),
      chatTemplate: await readFile(fixture('chat-template.jinja'), 'utf8'),
    },
  };
}

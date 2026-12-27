import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import { homeLayout, TOKENIZER_FILENAMES } from '@gyblos/config/home';
import { MODEL } from '@gyblos/engine-ollama/constants';

import { CLI_E2E_ENV } from './cli-e2e-constants';

const WORD_COUNTER = {
  tokenizer: JSON.stringify({
    version: '1.0',
    truncation: null,
    padding: null,
    added_tokens: [],
    normalizer: null,
    pre_tokenizer: { type: 'Whitespace' },
    post_processor: null,
    decoder: null,
    model: {
      type: 'WordPiece',
      unk_token: '[UNK]',
      continuing_subword_prefix: '##',
      max_input_chars_per_word: 100,
      vocab: { '[UNK]': 0 },
    },
  }),
  config: JSON.stringify({ tokenizer_class: 'PreTrainedTokenizer' }),
};

const sha256 = (body: string) =>
  createHash('sha256').update(body).digest('hex');

async function publicFiles(home: string) {
  const files = homeLayout({ GYBLOS_HOME: home }).artifacts.tokenizerFiles;
  return {
    tokenizer: await readFile(files.tokenizer, 'utf8'),
    config: await readFile(files.config, 'utf8'),
  };
}

export async function cliE2eTokenizer(home?: string) {
  const files = home ? await publicFiles(home) : WORD_COUNTER;
  const served = new Map([
    ['/' + TOKENIZER_FILENAMES.tokenizer, files.tokenizer],
    ['/' + TOKENIZER_FILENAMES.config, files.config],
  ]);
  const server = createServer((request, response) => {
    const body = served.get(request.url ?? '');
    if (body === undefined) response.writeHead(HTTP_STATUS.notFound).end();
    else response.writeHead(HTTP_STATUS.ok).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    env: {
      [CLI_E2E_ENV.tokenizer]: JSON.stringify({
        url: `http://${LOCALHOST}:${port}/`,
        ...(!home && {
          tokenizerSha256: sha256(files.tokenizer),
          configSha256: sha256(files.config),
        }),
      }),
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function installCliE2eTokenizer() {
  const value = process.env[CLI_E2E_ENV.tokenizer];
  if (!value) return undefined;
  const { url, ...hashes } = JSON.parse(value);
  Object.assign(MODEL, hashes);
  return { url: String(url) };
}

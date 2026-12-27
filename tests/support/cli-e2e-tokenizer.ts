import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { registerHooks } from 'node:module';
import type { AddressInfo } from 'node:net';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import {
  homeLayout,
  TOKENIZER_FILENAMES,
  tokenizerProfileLayout,
} from '@gyblos/config/home';
import {
  MODEL_IDS,
  TOKENIZER_ARTIFACT_LAYOUTS,
} from '@gyblos/protocol/constants';
import {
  pinnedTokenizer,
  tokenizerProfileSpec,
  type PublicTokenizer,
} from '@gyblos/protocol/models';

import { CLI_E2E_ENV } from './cli-e2e-constants';

interface ArtifactBodies {
  tokenizer: string;
  config: string;
  chatTemplate?: string;
}

export const WORD_COUNTER: ArtifactBodies = {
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

async function publicFiles(
  home: string,
  pin: Readonly<PublicTokenizer>,
): Promise<ArtifactBodies> {
  const profile = tokenizerProfileSpec(pin.meteringProfile);
  if (profile.artifacts.layout === TOKENIZER_ARTIFACT_LAYOUTS.PROFILE) {
    const files = tokenizerProfileLayout(
      { GYBLOS_HOME: home },
      pin.meteringProfile,
    ).files;
    return {
      tokenizer: await readFile(files.tokenizer, 'utf8'),
      config: await readFile(files.config, 'utf8'),
      chatTemplate: await readFile(files.chatTemplate, 'utf8'),
    };
  }
  const files = homeLayout({ GYBLOS_HOME: home }).artifacts.tokenizerFiles;
  return {
    tokenizer: await readFile(files.tokenizer, 'utf8'),
    config: await readFile(files.config, 'utf8'),
  };
}

function syntheticFiles(pin: Readonly<PublicTokenizer>): ArtifactBodies {
  return {
    ...WORD_COUNTER,
    ...(tokenizerProfileSpec(pin.meteringProfile).artifacts.chatTemplate
      ? { chatTemplate: 'synthetic chat template' }
      : {}),
  };
}

export async function cliE2eTokenizer(
  source?: string | ArtifactBodies,
  modelId: string = MODEL_IDS.QWEN3_0_6B,
) {
  const pin = pinnedTokenizer(modelId);
  if (!pin) throw new Error('CLI tokenizer model has no public pin.');
  const files =
    typeof source === 'string'
      ? await publicFiles(source, pin)
      : (source ?? syntheticFiles(pin));
  const served = new Map([
    ['/' + TOKENIZER_FILENAMES.tokenizer, files.tokenizer],
    ['/' + TOKENIZER_FILENAMES.config, files.config],
  ]);
  if (files.chatTemplate !== undefined)
    served.set('/' + TOKENIZER_FILENAMES.chatTemplate, files.chatTemplate);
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
        modelId,
        tokenizerSha256: sha256(files.tokenizer),
        configSha256: sha256(files.config),
        chatTemplateSha256:
          files.chatTemplate === undefined ? null : sha256(files.chatTemplate),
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
  const parsed: unknown = JSON.parse(value);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('url' in parsed) ||
    typeof parsed.url !== 'string' ||
    !('modelId' in parsed) ||
    typeof parsed.modelId !== 'string' ||
    !('tokenizerSha256' in parsed) ||
    typeof parsed.tokenizerSha256 !== 'string' ||
    !('configSha256' in parsed) ||
    typeof parsed.configSha256 !== 'string' ||
    !('chatTemplateSha256' in parsed) ||
    (typeof parsed.chatTemplateSha256 !== 'string' &&
      parsed.chatTemplateSha256 !== null)
  )
    throw new Error('Invalid CLI tokenizer fixture.');
  const models = import.meta.resolve('@gyblos/protocol/models');
  const source = `
    export * from ${JSON.stringify(models)};
    import { pinnedTokenizer as actualPinnedTokenizer } from ${JSON.stringify(models)};
    const original = actualPinnedTokenizer(${JSON.stringify(parsed.modelId)});
    if (!original) throw new Error('Unknown CLI tokenizer model.');
    const pin = Object.freeze({
      ...original,
      sha256: ${JSON.stringify(parsed.tokenizerSha256)},
      configSha256: ${JSON.stringify(parsed.configSha256)},
      chatTemplateSha256: ${JSON.stringify(parsed.chatTemplateSha256)},
    });
    export function pinnedTokenizer(value) {
      const current = actualPinnedTokenizer(value);
      return current === original ? pin : current;
    }
  `;
  registerHooks({
    resolve(name, context, next) {
      if (name === '@gyblos/protocol/models')
        return {
          url: 'data:text/javascript,' + encodeURIComponent(source),
          shortCircuit: true,
        };
      return next(name, context);
    },
  });
  return { url: parsed.url };
}

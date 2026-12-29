import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';

import {
  FILE_MODES,
  homeLayout,
  tokenizerProfileLayout,
  type HomeEnvironment,
} from '@gyblos/config';
import { createModelTokenizer } from '@gyblos/engine-ollama';
import {
  MODEL_IDS,
  TOKENIZER_ARTIFACT_LAYOUTS,
} from '@gyblos/protocol/constants';
import {
  pinnedTokenizer,
  pinnedTokenizerUsesChatTemplate,
  tokenizerProfileSpec,
  type PublicTokenizer,
} from '@gyblos/protocol/models';

import {
  NODE_ERROR_CODES,
  TOKENIZER_DOWNLOAD_MAX_BYTES,
  TOKENIZER_DOWNLOAD_TIMEOUT_MS,
  TOKENIZER_ORIGIN,
} from './constants';
import { NodeError } from './errors';
import { assertTokenizerHome } from './home';

const DEFAULT_TOKENIZER_MODEL = MODEL_IDS.QWEN3_0_6B;

type ArtifactName = 'tokenizer' | 'config' | 'chatTemplate';
type ArtifactFiles = {
  tokenizer: string;
  config: string;
  chatTemplate?: string;
};

class TokenizerArtifactError extends NodeError {
  constructor(message: string) {
    super(NODE_ERROR_CODES.TOKENIZER_ARTIFACT_INVALID);
    this.message = message;
  }
}

function artifactPin(modelId: string): Readonly<PublicTokenizer> {
  const pin = pinnedTokenizer(modelId);
  if (!pin)
    throw new TokenizerArtifactError('Model has no pinned public tokenizer.');
  return pin;
}

function artifactNames(pin: Readonly<PublicTokenizer>): ArtifactName[] {
  const names: ArtifactName[] = ['tokenizer', 'config'];
  if (pinnedTokenizerUsesChatTemplate(pin)) names.push('chatTemplate');
  return names;
}

function artifactLayout(
  environment: HomeEnvironment,
  pin: Readonly<PublicTokenizer>,
): { directory: string; files: ArtifactFiles } {
  const layout = tokenizerProfileSpec(pin.meteringProfile).artifacts.layout;
  if (layout === TOKENIZER_ARTIFACT_LAYOUTS.LEGACY_SHARED) {
    const artifacts = homeLayout(environment).artifacts;
    return {
      directory: artifacts.tokenizer,
      files: artifacts.tokenizerFiles,
    };
  }
  if (layout === TOKENIZER_ARTIFACT_LAYOUTS.PROFILE)
    return tokenizerProfileLayout(environment, pin.meteringProfile);
  throw new TokenizerArtifactError('Unsupported tokenizer artifact layout.');
}

export async function modelTokenizer(
  environment: HomeEnvironment = process.env,
  modelId: string = DEFAULT_TOKENIZER_MODEL,
) {
  const pin = artifactPin(modelId);
  await assertTokenizerHome(environment);
  const { files } = artifactLayout(environment, pin);
  let chatTemplate: string | undefined;
  if (pinnedTokenizerUsesChatTemplate(pin)) {
    if (!files.chatTemplate)
      throw new TokenizerArtifactError(
        'Pinned tokenizer layout has no chat template.',
      );
    chatTemplate = await readFile(files.chatTemplate, 'utf8');
  }
  return createModelTokenizer(
    {
      tokenizer: await readFile(files.tokenizer, 'utf8'),
      config: await readFile(files.config, 'utf8'),
      ...(chatTemplate === undefined ? {} : { chatTemplate }),
    },
    pin,
  );
}

const downloadFailed = (cause: unknown): never => {
  throw new NodeError(NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_FAILED, { cause });
};

// Count actual decoded bytes so absent or misleading response headers cannot bypass the cap.
async function boundedArtifactBody(response: Response) {
  if (!response.ok || !response.body)
    throw new NodeError(NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_FAILED);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read().catch(downloadFailed);
      if (done) break;
      size += value.byteLength;
      if (size > TOKENIZER_DOWNLOAD_MAX_BYTES) {
        await reader.cancel();
        throw new NodeError(NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_TOO_LARGE);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

export async function prepareModelTokenizer(
  environment: HomeEnvironment = process.env,
  modelId: string = DEFAULT_TOKENIZER_MODEL,
) {
  const pin = artifactPin(modelId);
  await assertTokenizerHome(environment);
  const { directory, files } = artifactLayout(environment, pin);
  const names = artifactNames(pin);
  const bodies = new Map<ArtifactName, string>();
  const artifactDirectory = pin.artifactDirectory
    ? `${pin.artifactDirectory}/`
    : '';
  for (const name of names) {
    const path = files[name];
    if (!path)
      throw new TokenizerArtifactError(
        'Pinned tokenizer artifact has no path.',
      );
    const response = await fetch(
      `${TOKENIZER_ORIGIN}/${pin.repository}/resolve/${pin.revision}/${artifactDirectory}${basename(path)}`,
      {
        signal: AbortSignal.timeout(TOKENIZER_DOWNLOAD_TIMEOUT_MS),
      },
    ).catch(downloadFailed);
    bodies.set(name, await boundedArtifactBody(response));
  }
  const tokenizer = bodies.get('tokenizer');
  const config = bodies.get('config');
  if (tokenizer === undefined || config === undefined)
    throw new TokenizerArtifactError(
      'Pinned tokenizer artifacts were not downloaded.',
    );
  let chatTemplate: string | undefined;
  if (pinnedTokenizerUsesChatTemplate(pin)) {
    chatTemplate = bodies.get('chatTemplate');
    if (chatTemplate === undefined)
      throw new TokenizerArtifactError(
        'Pinned chat template was not downloaded.',
      );
  }
  const verified = createModelTokenizer(
    {
      tokenizer,
      config,
      ...(chatTemplate === undefined ? {} : { chatTemplate }),
    },
    pin,
  );
  await mkdir(directory, {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  const staging = await mkdtemp(join(directory, '.tokenizer-'));
  try {
    for (const name of names) {
      const path = files[name];
      const body = bodies.get(name);
      if (!path || body === undefined)
        throw new TokenizerArtifactError(
          'Pinned tokenizer artifact has no path.',
        );
      await writeFile(join(staging, basename(path)), body, {
        flag: 'wx',
        mode: FILE_MODES.privateFile,
      });
    }
    for (const name of names) {
      const path = files[name];
      if (!path)
        throw new TokenizerArtifactError(
          'Pinned tokenizer artifact has no path.',
        );
      await rename(join(staging, basename(path)), path);
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return verified;
}

function expectedArtifactHash(
  pin: Readonly<PublicTokenizer>,
  name: ArtifactName,
) {
  if (name === 'tokenizer') return pin.sha256;
  if (name === 'config') return pin.configSha256;
  if (pin.chatTemplateSha256 === null)
    throw new TokenizerArtifactError('Pinned tokenizer artifact has no hash.');
  return pin.chatTemplateSha256;
}

async function verifyPresentArtifacts(
  pin: Readonly<PublicTokenizer>,
  files: ArtifactFiles,
  names: readonly ArtifactName[],
) {
  for (const name of names) {
    const path = files[name];
    if (!path)
      throw new TokenizerArtifactError(
        'Pinned tokenizer artifact has no path.',
      );
    let body: string;
    try {
      body = await readFile(path, 'utf8');
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        continue;
      throw error;
    }
    if (
      createHash('sha256').update(body).digest('hex') !==
      expectedArtifactHash(pin, name)
    )
      throw new TokenizerArtifactError(
        'Public tokenizer artifact hash mismatch.',
      );
  }
}

export async function ensureModelTokenizer(
  environment: HomeEnvironment = process.env,
  modelId: string = DEFAULT_TOKENIZER_MODEL,
) {
  try {
    return await modelTokenizer(environment, modelId);
  } catch (error) {
    // A filesystem or legacy-layout refusal is not permission to replace existing files.
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code !== 'ENOENT'
    )
      throw error;
    const pin = artifactPin(modelId);
    const { files } = artifactLayout(environment, pin);
    await verifyPresentArtifacts(pin, files, artifactNames(pin));
    return prepareModelTokenizer(environment, modelId);
  }
}

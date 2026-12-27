import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';

import { FILE_MODES, ROLE_FILES, RUN_MODES, runMode } from '@gyblos/config';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { NodeError } from '@gyblos/node/errors';
import { parseNodeConfig, type NodeConfig } from '@gyblos/node/node-config';
import { nodeConfigPath } from '@gyblos/node/node-config-file';
import { roleNetwork } from '@gyblos/node/roles';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  ENGINE_KINDS,
  P2P_ROLES,
  type EngineKind,
} from '@gyblos/protocol/constants';
import { WINDOWS } from '@gyblos/runtime/private-mode';
import { restrictDirectory } from '@gyblos/runtime/windows-acl';

import { failureEntry } from './cli-failure';
import { issueLine, urlOrigin } from './cli-format';
import { publicationNotice, transportAnswers } from './cli-init-transport';
import { jsonFailure, jsonSuccess } from './cli-json';
import { commandsFor } from './cli-next';
import {
  EXIT,
  INIT_DEFAULTS,
  INIT_ERRORS,
  SELLER_DOCS,
  type InitErrorCode,
} from './constants';
import {
  initToml,
  ollamaTag,
  type InitAnswers,
  type TransportFlags,
} from './init';
import { checkTarget, InitError, writeConfigFile } from './init-file';

// Answers a question typed at the terminal; rejects when the operator cancels.
export type Prompt = (question: string) => Promise<string>;

export interface InitOptions extends TransportFlags {
  engine?: string;
  url?: string;
  model?: string;
  upstreamModel?: string;
  contextTokens?: string;
  thinking?: string;
  maxConcurrentRequests?: string;
  apiKeyEnv?: string;
  dailyCap?: string;
  perBuyerCap?: string;
  network?: string;
  publish?: boolean;
  force: boolean;
}

interface InitOutput {
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  json?: boolean;
  platform?: NodeJS.Platform;
}

// Typed for "no API key" (a local OpenAI-compatible server such as LM Studio).
const NO_KEY = 'none';
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;
// Stands in for the API key while startup's rules check the file; init never reads the real one.
const KEY_PRESENT = 'present';
const HINTS: Readonly<Record<InitErrorCode, string>> = {
  [INIT_ERRORS.MISSING_VALUE]:
    'pass it as a flag, or run on a terminal to be asked',
  [INIT_ERRORS.INVALID_ENGINE]: 'the engine is ollama, openai or anthropic',
  [INIT_ERRORS.INVALID_NUMBER]:
    'caps and context sizes are whole numbers above zero',
  [INIT_ERRORS.INVALID_NETWORK]: 'the network is mainnet or devnet',
  [INIT_ERRORS.NETWORK_CHANGE]:
    'this home names another network, or its network cannot be read from config.toml or seller/role.json; pass --network with the network the home uses to continue it, or use another home (GYBLOS_HOME) or config path (GYBLOS_CONFIG). Nothing was written.',
  [INIT_ERRORS.CONFIG_INVALID]: `the seller would refuse these values (${SELLER_DOCS.REJECTED}); nothing was written`,
  [INIT_ERRORS.FILE_EXISTS]:
    'the config file already exists; pass --force to replace it',
  [INIT_ERRORS.UNSAFE_PATH]:
    'the config path is a symlink or not a regular file; nothing was written',
  [INIT_ERRORS.WRITE_FAILED]:
    'could not write the config file; check the directory exists and is writable',
  [INIT_ERRORS.CANCELLED]: 'nothing was written',
};

const isEngine = (value: string): value is EngineKind =>
  (Object.values(ENGINE_KINDS) as string[]).includes(value);

function count(value: string, flag: string) {
  if (!POSITIVE_INTEGER.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InitError(INIT_ERRORS.INVALID_NUMBER, flag);
  return Number(value);
}

// A flag wins; otherwise the terminal is asked with the default shown; otherwise the default is taken.
async function ask(
  prompt: Prompt | undefined,
  flag: string,
  question: string,
  given: string | undefined,
  fallback?: string,
) {
  if (given !== undefined) return given;
  const shown = fallback === undefined ? '' : ` [${fallback}]`;
  const answer = prompt ? (await prompt(`${question}${shown}: `)).trim() : '';
  const value = answer || fallback;
  if (!value) throw new InitError(INIT_ERRORS.MISSING_VALUE, flag);
  return value;
}

type RemoteAnswers = Pick<
  InitAnswers,
  'upstreamModel' | 'contextTokens' | 'apiKeyEnv'
>;

// Remote APIs only: the provider's model name, its context window and the key's variable.
async function remoteAnswers(
  engine: EngineKind,
  model: string,
  options: InitOptions,
  prompt: Prompt | undefined,
): Promise<RemoteAnswers> {
  const upstreamModel = await ask(
    prompt,
    '--upstream-model',
    'Model name at the provider',
    options.upstreamModel,
    model,
  );
  const contextTokens = count(
    await ask(
      prompt,
      '--context-tokens',
      'Context window in tokens',
      options.contextTokens,
    ),
    '--context-tokens',
  );
  const apiKeyEnv = await ask(
    prompt,
    '--api-key-env',
    engine === ENGINE_KINDS.OPENAI
      ? `Variable holding the API key (${NO_KEY} for no key)`
      : 'Variable holding the API key',
    options.apiKeyEnv,
    engine === ENGINE_KINDS.OPENAI
      ? INIT_DEFAULTS.openaiKeyEnv
      : INIT_DEFAULTS.anthropicKeyEnv,
  );
  // Only an OpenAI-compatible server may run without a key; for Anthropic, startup refuses the offer.
  return {
    upstreamModel,
    contextTokens,
    ...(apiKeyEnv === NO_KEY && engine === ENGINE_KINDS.OPENAI
      ? {}
      : { apiKeyEnv }),
  };
}

async function freeAnswers(options: InitOptions, prompt: Prompt | undefined) {
  const dailyTokenCap = count(
    await ask(
      prompt,
      '--daily-cap',
      'Free tokens per day, all buyers',
      options.dailyCap,
      INIT_DEFAULTS.dailyTokenCap,
    ),
    '--daily-cap',
  );
  const perBuyerCap = count(
    await ask(
      prompt,
      '--per-buyer-cap',
      'Free tokens per buyer per day',
      options.perBuyerCap,
      INIT_DEFAULTS.perBuyerCap,
    ),
    '--per-buyer-cap',
  );
  return {
    dailyTokenCap,
    perBuyerCap,
    ...(await transportAnswers(options, prompt)),
  };
}

async function answersFrom(
  options: InitOptions,
  prompt: Prompt | undefined,
  platform: NodeJS.Platform,
): Promise<InitAnswers> {
  const engine = await ask(
    prompt,
    '--engine',
    'Engine (ollama, openai or anthropic)',
    options.engine,
    ENGINE_KINDS.OLLAMA,
  );
  if (!isEngine(engine))
    throw new InitError(INIT_ERRORS.INVALID_ENGINE, '--engine');
  const local = engine === ENGINE_KINDS.OLLAMA;
  const ollamaUrl =
    platform === 'win32'
      ? INIT_DEFAULTS.ollamaUrlWindows
      : INIT_DEFAULTS.ollamaUrl;
  const defaultUrl = local
    ? ollamaUrl
    : engine === ENGINE_KINDS.OPENAI
      ? INIT_DEFAULTS.openaiUrl
      : INIT_DEFAULTS.anthropicUrl;
  const url = await ask(prompt, '--url', 'Engine URL', options.url, defaultUrl);
  const model = await ask(
    prompt,
    '--model',
    'Model to offer',
    options.model,
    local ? INIT_DEFAULTS.ollamaModel : undefined,
  );
  const remote = local
    ? {}
    : await remoteAnswers(engine, model, options, prompt);
  return {
    engine,
    url,
    model,
    ...remote,
    thinking: options.thinking,
    maxConcurrentRequests:
      options.maxConcurrentRequests === undefined
        ? undefined
        : count(options.maxConcurrentRequests, '--max-concurrent-requests'),
    ...(await freeAnswers(options, prompt)),
  };
}

// Startup's own offer rules (engine, model, URL and key variable), with the key stood in for.
function startupRefusal(config: NodeConfig, answers: InitAnswers) {
  try {
    sellerSettings(
      config,
      answers.apiKeyEnv ? { [answers.apiKeyEnv]: KEY_PRESENT } : {},
    );
    return undefined;
  } catch (error) {
    if (error instanceof NodeError) return error.code;
    throw error;
  }
}

function nextSteps(
  answers: InitAnswers,
  platform: NodeJS.Platform,
  config: NodeConfig,
  explicitPublish: boolean | undefined,
) {
  const steps: string[] = [];
  if (config.transport?.https) {
    if (explicitPublish) steps.push(publicationNotice(config.transport.mode));
    else if (!answers.publish)
      steps.push(
        'Discovery is off. The seller keeps its origin out of the index and can still accept direct connections.',
      );
  }
  if (answers.apiKeyEnv)
    steps.push(
      platform === 'win32'
        ? `Set ${answers.apiKeyEnv} to your API key in the terminal that runs Gyblos; ${SELLER_DOCS.API_KEY} shows how.`
        : `Put ${answers.apiKeyEnv}=<your API key> in seller.env (mode 600); ${SELLER_DOCS.API_KEY} shows how.`,
    );
  if (answers.engine === ENGINE_KINDS.OLLAMA)
    steps.push(
      `Pull the model into that Ollama: OLLAMA_HOST=${new URL(answers.url).host} ollama pull ${ollamaTag(answers.model)}`,
    );
  if (config.transport?.https)
    steps.push(
      `For ${config.transport.mode} mode, save the certificate chain in seller/${ROLE_FILES.tlsCert} and the matching private key in seller/${ROLE_FILES.tlsKey} under the Gyblos home. Set both files to mode 600.`,
    );
  steps.push(
    platform === 'win32'
      ? 'Run `gyblos doctor`, then `gyblos seller start`.'
      : 'Run `gyblos doctor`, then `gyblos seller start` or `gyblos seller service install`.',
  );
  return steps;
}

function initFailure(
  output: InitOutput,
  json: boolean,
  code: InitErrorCode,
  message: string,
  exit: number,
  detail?: Record<string, unknown>,
) {
  if (json)
    return jsonFailure(
      output,
      failureEntry(code),
      message,
      exit,
      detail === undefined ? { code } : { code, ...detail },
    );
  output.stderr(`${message}\n`);
  return exit;
}

function initSuccess(
  output: InitOutput,
  path: string,
  network: SolanaNetwork,
  config: NodeConfig,
  answers: InitAnswers,
  steps: readonly string[],
) {
  jsonSuccess(output, {
    path,
    network,
    version: config.version,
    transportMode: config.transport?.mode,
    offer: {
      engine: answers.engine,
      model: answers.model,
      url: urlOrigin(answers.url),
    },
    discovery: { publish: answers.publish },
    next: steps.map((step) => commandsFor(runMode(output.env), step)),
  });
}

async function configNetwork(path: string) {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new InitError(INIT_ERRORS.NETWORK_CHANGE);
  }
  const parsed = parseNodeConfig(text);
  if (!parsed.ok) throw new InitError(INIT_ERRORS.NETWORK_CHANGE);
  return parsed.config.node.network;
}

async function sellerRoleNetwork(environment: InitOutput['env']) {
  return roleNetwork(P2P_ROLES.SELLER, environment).catch(() => {
    throw new InitError(INIT_ERRORS.NETWORK_CHANGE);
  });
}

async function checkTargetNetwork(
  options: InitOptions,
  path: string,
  environment: InitOutput['env'],
): Promise<SolanaNetwork> {
  await checkTarget(path, options.force);
  if (options.network !== undefined) {
    const network = Object.values(SOLANA_NETWORKS).find(
      (name) => name === options.network,
    );
    if (network === undefined)
      throw new InitError(INIT_ERRORS.INVALID_NETWORK, '--network');
    return network;
  }
  const named = [
    await configNetwork(path),
    await sellerRoleNetwork(environment),
  ];
  if (
    named.some(
      (network) => network !== undefined && network !== SOLANA_NETWORKS.MAINNET,
    )
  )
    throw new InitError(INIT_ERRORS.NETWORK_CHANGE);
  return SOLANA_NETWORKS.MAINNET;
}

export async function initCommand(
  options: InitOptions,
  output: InitOutput,
  prompt?: Prompt,
) {
  const json = output.json === true;
  const platform = output.platform ?? process.platform;
  const write = json ? () => undefined : output.stderr;
  const fail = (
    code: InitErrorCode,
    message: string,
    exit: number,
    detail?: Record<string, unknown>,
  ) => initFailure(output, json, code, message, exit, detail);
  const { path, explicit } = nodeConfigPath(output.env, output.cwd);
  try {
    const network = await checkTargetNetwork(options, path, output.env);
    let answers: InitAnswers;
    try {
      answers = await answersFrom(options, prompt, platform);
    } catch (error) {
      if (error instanceof InitError) throw error;
      return fail(
        INIT_ERRORS.CANCELLED,
        `${INIT_ERRORS.CANCELLED}: ${HINTS[INIT_ERRORS.CANCELLED]}`,
        EXIT.interrupted,
      );
    }
    const text = initToml(answers, network);
    const parsed = parseNodeConfig(text);
    if (!parsed.ok) {
      for (const issue of parsed.issues) write(issueLine(issue));
      return fail(
        INIT_ERRORS.CONFIG_INVALID,
        `${INIT_ERRORS.CONFIG_INVALID}: ${HINTS[INIT_ERRORS.CONFIG_INVALID]}`,
        EXIT.failure,
        { issues: parsed.issues },
      );
    }
    const refusal = startupRefusal(parsed.config, answers);
    if (refusal) {
      write(`  ${refusal}\n`);
      return fail(
        INIT_ERRORS.CONFIG_INVALID,
        `${INIT_ERRORS.CONFIG_INVALID}: ${HINTS[INIT_ERRORS.CONFIG_INVALID]}`,
        EXIT.failure,
        { refusal },
      );
    }
    // Checked again: the file may have appeared or changed while the operator was answering.
    await checkTarget(path, options.force);
    // The packaged release's home may not exist yet when init is its first command.
    if (!explicit && runMode(output.env) === RUN_MODES.PACKAGED) {
      const created = await mkdir(dirname(path), {
        recursive: true,
        mode: FILE_MODES.privateDirectory,
      });
      // On Windows a home it creates is restricted to this account, as setup's would be.
      if (created && WINDOWS) await restrictDirectory(dirname(path));
    }
    await writeConfigFile(path, text, options.force);
    const steps = nextSteps(answers, platform, parsed.config, options.publish);
    if (json) {
      initSuccess(output, path, network, parsed.config, answers, steps);
      return EXIT.ok;
    }
    output.stdout(
      `Wrote ${path}: free offer ${answers.model} via ${answers.engine} ${urlOrigin(answers.url)}; discovery ${answers.publish ? 'on' : 'off'}\nNext:\n${commandsFor(runMode(output.env), steps.map((step, index) => `  ${index + 1}. ${step}\n`).join(''))}`,
    );
    return EXIT.ok;
  } catch (error) {
    if (!(error instanceof InitError)) throw error;
    const subject = error.subject ? ` ${error.subject}` : '';
    return fail(
      error.code,
      `${error.code}${subject}: ${HINTS[error.code]}`,
      EXIT.failure,
    );
  }
}

// Questions on the controlling terminal; Ctrl-C or end of input cancels the pending one.
export function terminalPrompt() {
  let terminal: Interface | undefined;
  const cancel = new AbortController();
  return {
    prompt: (question: string) => {
      if (!terminal) {
        terminal = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        terminal.on('SIGINT', () => cancel.abort());
        terminal.on('close', () => cancel.abort());
      }
      return terminal.question(question, { signal: cancel.signal });
    },
    close: () => terminal?.close(),
    // Aborted by Ctrl+C or end of input once a question has been asked.
    signal: cancel.signal,
  };
}

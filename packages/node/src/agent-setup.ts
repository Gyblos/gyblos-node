// Shared configuration text and safe merges for coding agents using one local buyer endpoint.
// Pure configuration only: no files, network or secret values; tokens use environment references.
// Node owns the generators, and each host owns its file writes.
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { parse } from 'smol-toml';

import { LOOPBACK_HOST_NAMES } from '@gyblos/config';

import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  CODEX_LEGACY_MARKS,
  CODEX_MARKS,
  type AgentEndpoint,
  type AgentKeyFile,
  type AgentModel,
} from './agent-setup-constants';
import {
  agentModelDefaults,
  AgentSetupError,
  codexStartMarker,
} from './agent-setup-metadata';
import { codexProfileText, profileNames } from './agent-setup-profiles';

export {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  CODEX_MARKS,
  type AgentEndpoint,
  type AgentKeyFile,
  type AgentModel,
  type AgentTool,
} from './agent-setup-constants';
export { codexProfileText, profileNames } from './agent-setup-profiles';
export { AgentSetupError } from './agent-setup-metadata';

// The file a tool reads, honoring the variables each tool uses to move its configuration.
export function agentFilePath(
  tool: keyof typeof AGENT_SETUP.files,
  home: string,
  environment: Readonly<Record<string, string | undefined>> = {},
) {
  if (tool === AGENT_TOOLS.CODEX)
    return join(
      environment.CODEX_HOME || join(home, '.codex'),
      AGENT_SETUP.files.codex,
    );
  if (tool === AGENT_TOOLS.PI)
    return join(
      environment.PI_CODING_AGENT_DIR || join(home, '.pi/agent'),
      AGENT_SETUP.files.pi,
    );
  return (
    environment.OPENCODE_CONFIG ||
    join(
      environment.XDG_CONFIG_HOME || join(home, '.config'),
      'opencode',
      AGENT_SETUP.files.opencode,
    )
  );
}

function checked(endpoint: AgentEndpoint): AgentEndpoint {
  const url = new URL(endpoint.origin);
  const loopback = LOOPBACK_HOST_NAMES.some((host) => host === url.hostname);
  if (
    url.protocol !== 'http:' ||
    !loopback ||
    url.origin !== endpoint.origin ||
    !endpoint.models.length ||
    endpoint.models.length > AGENT_SETUP.maxModels ||
    endpoint.models.some(
      (model) =>
        !AGENT_SETUP.namePattern.test(model.id) ||
        !Number.isSafeInteger(model.maxOutputTokens) ||
        model.maxOutputTokens < 1 ||
        (model.contextTokens !== undefined &&
          (!Number.isSafeInteger(model.contextTokens) ||
            model.contextTokens <= model.maxOutputTokens ||
            model.contextTokens > AGENT_SETUP.maxContextTokens)),
    ) ||
    (endpoint.tokenEnv !== undefined &&
      !AGENT_SETUP.envPattern.test(endpoint.tokenEnv)) ||
    (endpoint.keyFile !== undefined &&
      (endpoint.tokenEnv !== undefined ||
        !AGENT_SETUP.keyPathPattern.test(endpoint.keyFile.path) ||
        (endpoint.keyFile.powershell !== undefined &&
          !AGENT_SETUP.keyPathPattern.test(endpoint.keyFile.powershell))))
  )
    throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  return { ...endpoint, models: endpoint.models.map(agentModelDefaults) };
}
const context = (model: AgentModel) =>
  model.contextTokens ?? AGENT_SETUP.contextTokens;
const base = (endpoint: AgentEndpoint) => `${endpoint.origin}/v1`;

export function agentKeyCommand(keyFile: AgentKeyFile) {
  return keyFile.powershell
    ? {
        command: keyFile.powershell,
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Get-Content -Raw -LiteralPath '${keyFile.path}'`,
        ],
      }
    : { command: '/bin/cat', args: [keyFile.path] };
}
export function agentKeyShell(keyFile: AgentKeyFile) {
  const { command, args } = agentKeyCommand(keyFile);
  return keyFile.powershell
    ? [`"${command}"`, ...args.slice(0, -1), `"${args.at(-1)}"`].join(' ')
    : `${command} '${keyFile.path}'`;
}
const opencodeKey = (keyFile: AgentKeyFile) =>
  `{file:${keyFile.powershell ? keyFile.path.replaceAll('\\', '/') : keyFile.path}}`;

// OpenCode: an openai-compatible provider with every model and its limits.
export function opencodeProvider(endpoint: AgentEndpoint) {
  const { models, tokenEnv, keyFile } = checked(endpoint);
  return {
    npm: '@ai-sdk/openai-compatible',
    name: AGENT_SETUP.name,
    options: {
      baseURL: base(endpoint),
      apiKey: keyFile
        ? opencodeKey(keyFile)
        : tokenEnv
          ? `{env:${tokenEnv}}`
          : AGENT_SETUP.freeKey,
    },
    models: Object.fromEntries(
      models.map((model) => [
        model.id,
        {
          name: model.id,
          tool_call: true,
          limit: { context: context(model), output: model.maxOutputTokens },
        },
      ]),
    ),
  };
}

// pi: a provider speaking Chat Completions, without the OpenAI-only options it would otherwise send.
export function piProvider(endpoint: AgentEndpoint) {
  const { models, tokenEnv, keyFile } = checked(endpoint);
  return {
    baseUrl: base(endpoint),
    api: 'openai-completions',
    apiKey: keyFile
      ? `!${agentKeyShell(keyFile)}`
      : tokenEnv
        ? `$${tokenEnv}`
        : AGENT_SETUP.freeKey,
    models: models.map((model) => ({
      id: model.id,
      name: model.id,
      reasoning: false,
      input: ['text'],
      contextWindow: context(model),
      maxTokens: model.maxOutputTokens,
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        supportsStrictMode: false,
      },
    })),
  };
}

// Codex CLI: the provider, tables only, so the block can sit at the end of any config.toml. It speaks the
// Responses API with retries off (a retry would resend the prompt). Codex CLI 0.162+ refuses `[profiles.*]`
// tables in config.toml, so each model gets its own profile file beside it (see codexProfiles); run
// `codex --profile gyblos` (the first model) or `codex --profile gyblos-<model>`. A profile carries the
// model's context size when it is known (`--context`), so Codex compacts in time; either way, when a
// conversation outgrows what a seller serves, the buyer answers with the code Codex compacts on.
export function codexBlock(endpoint: AgentEndpoint) {
  const { tokenEnv, keyFile } = checked(endpoint);
  const auth = keyFile && agentKeyCommand(keyFile);
  return [
    CODEX_MARKS.start,
    `[model_providers.${AGENT_SETUP.provider}]`,
    `name = ${toml(AGENT_SETUP.name)}`,
    `base_url = ${toml(base(endpoint))}`,
    ...(tokenEnv ? [`env_key = ${toml(tokenEnv)}`] : []),
    'wire_api = "responses"',
    ...(auth ? [] : ['requires_openai_auth = false']),
    'supports_websockets = false',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    ...(auth
      ? [
          `[model_providers.${AGENT_SETUP.provider}.auth]`,
          `command = ${toml(auth.command)}`,
          `args = [${auth.args.map(toml).join(', ')}]`,
        ]
      : []),
    CODEX_MARKS.end,
  ].join('\n');
}
const toml = (value: string) => JSON.stringify(value);
// One profile file per model, named `<profile>.config.toml` in the Codex home: `gyblos` for the first model
// and `gyblos-<model>` for each. Every file starts with CODEX_MARKS.profile, so a later run replaces only
// files it wrote.
export function codexProfiles(endpoint: AgentEndpoint) {
  const { models } = checked(endpoint);
  const profile = (name: string, model: AgentModel) => ({
    name,
    file: `${name}${AGENT_SETUP.codexProfileSuffix}`,
    text: codexProfileText(
      [
        CODEX_MARKS.profile,
        `model_provider = ${toml(AGENT_SETUP.provider)}`,
        `model = ${toml(model.id)}`,
        // No seller runs web search; leaving it out also keeps it out of every request.
        'web_search = "disabled"',
        // Codex compacts before the input leaves no room for the seller's reserved answer.
        ...(model.contextTokens === undefined
          ? []
          : [
              `model_context_window = ${model.contextTokens}`,
              `model_auto_compact_token_limit = ${model.contextTokens - model.maxOutputTokens}`,
            ]),
        '',
      ].join('\n'),
    ),
  });
  return [
    profile(AGENT_SETUP.provider, models[0]!),
    ...profileNames(models).map((name, index) => profile(name, models[index]!)),
  ];
}
// A profile file's new text: written when absent or when an earlier run wrote it, refused otherwise.
export function mergedCodexProfile(text: string, existing: string | undefined) {
  if (existing === undefined) return text;
  const lines = existing.split('\n').map((line) => line.replace(/\r$/, ''));
  const fields = Object.keys(configToml(existing));
  if (
    (lines[0] !== CODEX_MARKS.profile &&
      lines[0] !== CODEX_LEGACY_MARKS.profile) ||
    fields.some((field) => !CODEX_PROFILE_FIELDS.includes(field))
  )
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
  return text;
}
const CODEX_PROFILE_FIELDS: readonly string[] = [
  'model_provider',
  'model',
  'web_search',
  'model_context_window',
  'model_auto_compact_token_limit',
];
// Claude Code: environment for one shell. `/model <name>` then switches among the endpoint's models.
export function claudeCodeEnvironment(endpoint: AgentEndpoint) {
  const { tokenEnv } = checked(endpoint);
  const key = tokenEnv ? `"$${tokenEnv}"` : AGENT_SETUP.freeKey;
  const [url, ...models] = claudeCodeVariables(endpoint);
  return [
    `export ${url![0]}=${url![1]}`,
    'unset ANTHROPIC_API_KEY',
    `export ANTHROPIC_AUTH_TOKEN=${key}`,
    ...models.map(([name, value]) => `export ${name}=${value}`),
  ].join('\n');
}
export function claudeCodeSettings(endpoint: AgentEndpoint) {
  const { keyFile } = checked(endpoint);
  if (!keyFile) throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  return `${JSON.stringify(
    {
      apiKeyHelper: agentKeyShell(keyFile),
      env: Object.fromEntries(claudeCodeVariables(endpoint)),
    },
    null,
    2,
  )}\n`;
}
function claudeCodeVariables(endpoint: AgentEndpoint): [string, string][] {
  const { models } = checked(endpoint);
  const first = models[0]!;
  return [
    ['ANTHROPIC_BASE_URL', endpoint.origin],
    ['ANTHROPIC_MODEL', first.id],
    // Claude Code's own aliases (and the subagents that use them) would ask for Anthropic models this
    // endpoint does not serve; each points at a served one. The others are picked with /model <name>.
    ['ANTHROPIC_DEFAULT_OPUS_MODEL', first.id],
    ['ANTHROPIC_DEFAULT_SONNET_MODEL', first.id],
    ['ANTHROPIC_DEFAULT_HAIKU_MODEL', first.id],
    ...(models[1]
      ? [['ANTHROPIC_CUSTOM_MODEL_OPTION', models[1].id] as [string, string]]
      : []),
    [
      'CLAUDE_CODE_MAX_CONTEXT_TOKENS',
      String(Math.min(...models.map(context))),
    ],
    ['CLAUDE_CODE_MAX_OUTPUT_TOKENS', String(first.maxOutputTokens)],
    ['CLAUDE_CODE_DISABLE_THINKING', '1'],
  ];
}

type Json = Record<string, unknown>;
function jsonObject(text: string | undefined): Json {
  if (text === undefined || !text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Json;
  } catch {
    // Comments or other JSONC: refused below rather than rewritten without them.
  }
  throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
}
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {};

// The tool's file with the gyblos provider set and everything else kept as it was. OpenCode gets a
// default model only when the user has none.
export function mergedAgentFile(
  tool: typeof AGENT_TOOLS.OPENCODE | typeof AGENT_TOOLS.PI,
  endpoint: AgentEndpoint,
  existing: string | undefined,
) {
  const file = jsonObject(existing);
  if (tool === AGENT_TOOLS.OPENCODE) {
    const agent = object(file.agent);
    const title = object(agent.title);
    const merged: Json = {
      $schema: 'https://opencode.ai/config.json',
      ...file,
      agent: {
        ...agent,
        title: { ...title, disable: true },
      },
      provider: {
        ...object(file.provider),
        [AGENT_SETUP.provider]: opencodeProvider(endpoint),
      },
    };
    merged.model ??= `${AGENT_SETUP.provider}/${endpoint.models[0]!.id}`;
    return `${JSON.stringify(merged, null, 2)}\n`;
  }
  return `${JSON.stringify(
    {
      ...file,
      providers: {
        ...object(file.providers),
        [AGENT_SETUP.provider]: piProvider(endpoint),
      },
    },
    null,
    2,
  )}\n`;
}

// Validate complete TOML, not table prefixes: quoted/escaped names must obey the same collision rules.
function configToml(text: string): Json {
  try {
    return parse(text);
  } catch {
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
  }
}
// The managed block of an earlier run. Before Codex CLI 0.162 it also held `[profiles.gyblos*]` tables;
// replacing the block drops them, which Codex now requires.
function managedBlock(text: string) {
  const managed = configToml(text);
  const provider = object(managed.model_providers);
  const profiles = object(managed.profiles);
  const sample = {
    origin: 'http://127.0.0.1:4031',
    models: [{ id: 'model', maxOutputTokens: 1 }],
  };
  const providerKeys = [
    codexBlock({ ...sample, tokenEnv: 'TOKEN' }),
    codexBlock({ ...sample, keyFile: { path: '/key' } }),
  ].flatMap((block) =>
    Object.keys(
      object(object(configToml(block).model_providers)[AGENT_SETUP.provider]),
    ),
  );
  if (
    Object.keys(managed).some(
      (key) => key !== 'model_providers' && key !== 'profiles',
    ) ||
    Object.keys(provider).some((key) => key !== AGENT_SETUP.provider) ||
    Object.keys(object(provider[AGENT_SETUP.provider])).some(
      (key) => !providerKeys.includes(key),
    ) ||
    Object.entries(profiles).some(
      ([key, value]) =>
        !key.startsWith(AGENT_SETUP.provider) ||
        Object.keys(object(value)).some(
          (field) => !CODEX_PROFILE_FIELDS.includes(field),
        ),
    )
  )
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
}
// config.toml with exactly one managed block replaced, retaining all unrelated text and tables.
export function mergedCodexConfig(
  endpoint: AgentEndpoint,
  existing: string | undefined,
) {
  const block = codexBlock(endpoint);
  const text = existing ?? '';
  const original = configToml(text);
  const startMarker = codexStartMarker(text);
  const start = text.indexOf(startMarker);
  const end = text.indexOf(CODEX_MARKS.end);
  let outside = text;
  let merged: string;
  let prior: Json | undefined;
  if (start >= 0 || end >= 0) {
    const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
    if (
      start < 0 ||
      end < start ||
      text.indexOf(startMarker, start + 1) >= 0 ||
      text.indexOf(CODEX_MARKS.end, end + 1) >= 0 ||
      !lines.includes(startMarker) ||
      !lines.includes(CODEX_MARKS.end)
    )
      throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
    managedBlock(text.slice(start, end));
    prior = configToml(text.slice(start, end));
    outside = text.slice(0, start) + text.slice(end + CODEX_MARKS.end.length);
    merged =
      text.slice(0, start) + block + text.slice(end + CODEX_MARKS.end.length);
  } else
    merged = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${block}\n`;
  const user = configToml(outside);
  if (
    Object.hasOwn(object(user.model_providers), AGENT_SETUP.provider) ||
    Object.keys(object(user.profiles)).some((key) =>
      key.startsWith(AGENT_SETUP.provider),
    )
  )
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
  const joined = (managed: Json) => ({
    ...user,
    model_providers: {
      ...object(user.model_providers),
      ...object(managed.model_providers),
    },
    ...(Object.hasOwn(user, 'profiles') || Object.hasOwn(managed, 'profiles')
      ? {
          profiles: { ...object(user.profiles), ...object(managed.profiles) },
        }
      : {}),
  });
  if (
    (prior &&
      !isDeepStrictEqual(original, joined(prior), { skipPrototype: true })) ||
    !isDeepStrictEqual(configToml(merged), joined(configToml(block)), {
      skipPrototype: true,
    })
  )
    throw new AgentSetupError(AGENT_SETUP_CODES.FILE);
  return merged;
}

import { LOOPBACK_HOST_NAMES } from '@gyblos/config';

import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  type AgentEndpoint,
  type AgentKeyFile,
  type AgentModel,
} from './agent-setup-constants';
import { agentModelDefaults, AgentSetupError } from './agent-setup-metadata';

export function checked(endpoint: AgentEndpoint): AgentEndpoint {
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
export const context = (model: AgentModel) =>
  model.contextTokens ?? AGENT_SETUP.contextTokens;
export const base = (endpoint: AgentEndpoint) => `${endpoint.origin}/v1`;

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
export const opencodeKey = (keyFile: AgentKeyFile) =>
  `{file:${keyFile.powershell ? keyFile.path.replaceAll('\\', '/') : keyFile.path}}`;
export function claudeSettingsText(
  keyFile: AgentKeyFile | undefined,
  variables: [string, string][],
) {
  if (!keyFile) throw new AgentSetupError(AGENT_SETUP_CODES.ENDPOINT);
  return `${JSON.stringify({ apiKeyHelper: agentKeyShell(keyFile), env: Object.fromEntries(variables) }, null, 2)}\n`;
}

export function claudeCodeModels(served: readonly AgentModel[]) {
  const usable = served.filter(
    (model) => context(model) >= AGENT_SETUP.claudeContextTokens,
  );
  return usable.length ? usable : served;
}

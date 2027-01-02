import {
  NODE_CONFIG_SOURCES,
  NODE_SETTINGS,
  SELLER_TRANSPORT_MODES,
  type NodeSettingKey,
} from '@gyblos/node/constants';
import {
  readNodeConfigFile,
  type NodeConfig,
  type NodeOffer,
} from '@gyblos/node/node-config';
import {
  resolveNodeConfig,
  type NodeSettings,
  type SettingOrigin,
} from '@gyblos/node/node-config-resolve';
import { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';

import { CLI_FAILURE_CODES } from './cli-constants';
import type { CliContext } from './cli-context';
import { COLUMN, issueLine, URL_HIDDEN, urlOrigin } from './cli-format';
import { jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';

const URL_SETTINGS: ReadonlySet<NodeSettingKey> = new Set([
  NODE_SETTINGS.RPC_URL,
  NODE_SETTINGS.RELAY_URLS,
  NODE_SETTINGS.DISCOVERY_URL,
]);

const IROH_SETTINGS: ReadonlySet<NodeSettingKey> = new Set([
  NODE_SETTINGS.RELAY_URLS,
  NODE_SETTINGS.RELAY_TOKEN_ENV,
  NODE_SETTINGS.RELAY_ONLY,
  NODE_SETTINGS.IROH_BIND,
  NODE_SETTINGS.IROH_EXTERNAL_ADDRESS,
]);

function describeValue(
  setting: NodeSettingKey,
  value: NodeSettings[keyof NodeSettings],
) {
  if (value === undefined) return '(unset)';
  if (URL_SETTINGS.has(setting)) {
    if (typeof value === 'string') return urlOrigin(value);
    if (Array.isArray(value))
      return value
        .map((item) =>
          typeof item === 'string' ? urlOrigin(item) : URL_HIDDEN,
        )
        .join(', ');
  }
  if (!Array.isArray(value)) return String(value);
  return value.every((item) => typeof item === 'string')
    ? value.join(', ')
    : `${value.length} item(s)`;
}

function settingValue(settings: NodeSettings, origin: SettingOrigin) {
  return origin.source === NODE_CONFIG_SOURCES.ENV
    ? `<from ${origin.name}>`
    : describeValue(origin.setting, settings[origin.setting]);
}

function settingLine(settings: NodeSettings, origin: SettingOrigin) {
  const value = settingValue(settings, origin);
  const source =
    origin.source === NODE_CONFIG_SOURCES.DEFAULT
      ? 'default'
      : `${origin.source} ${origin.name}`;
  return `  ${origin.setting.padEnd(COLUMN)} ${value}  (${source})\n`;
}

function offerLine(entry: NodeOffer, index: number) {
  const { pricing: terms } = entry;
  const cache =
    terms.kind === OFFER_PRICING_KINDS.PAID &&
    terms.cachedInputPerMtok !== undefined
      ? `${terms.cachedInputPerMtok} cached in / `
      : '';
  const pricing =
    terms.kind === OFFER_PRICING_KINDS.PAID
      ? `${terms.inputPerMtok} in / ${cache}${terms.outputPerMtok} out ${terms.currency} per Mtok`
      : `free, ${terms.dailyTokenCap} tokens/day, ${terms.perBuyerCap} per buyer`;
  return `  [${index}] ${entry.model.id} (${entry.model.kind}) via ${entry.engine.kind} ${urlOrigin(entry.engine.url)}; reasoning ${entry.reasoning.join(',')}; ${pricing}\n`;
}

function sellerSummary(config: NodeConfig, all: SettingOrigin[]) {
  const transportMode = config.transport?.mode;
  const maxConcurrentRequests = config.limits?.maxConcurrentRequests;
  const origins =
    transportMode === SELLER_TRANSPORT_MODES.HTTPS
      ? all.filter(({ setting }) => !IROH_SETTINGS.has(setting))
      : all;
  const lines: string[] = [];
  if (transportMode)
    lines.push(
      `  ${'transportMode'.padEnd(COLUMN)} ${transportMode}  (file transport.mode)\n`,
    );
  if (maxConcurrentRequests !== undefined)
    lines.push(
      `  ${'maxConcurrentRequests'.padEnd(COLUMN)} ${maxConcurrentRequests}  (file limits.max_concurrent_requests)\n`,
    );
  return { origins, lines, data: { transportMode, maxConcurrentRequests } };
}

export async function validate(
  path: string,
  context: CliContext,
  json: boolean,
) {
  const parsed = await readNodeConfigFile(path);
  if (!parsed.ok) {
    if (json)
      return jsonFailure(
        context,
        CLI_FAILURE_CODES.CONFIG_INVALID,
        `the configuration file is invalid (${parsed.issues.length} issue(s))`,
        EXIT.failure,
        { phase: 'file', issues: parsed.issues },
      );
    context.stderr(`${path}: INVALID (${parsed.issues.length} issue(s))\n`);
    for (const issue of parsed.issues) context.stderr(issueLine(issue));
    return EXIT.failure;
  }
  const result = resolveNodeConfig({ file: parsed.config, env: context.env });
  if (!json)
    for (const warning of [...parsed.warnings, ...result.warnings])
      context.stderr(`warning${issueLine(warning)}`);
  if (!result.ok) {
    if (json)
      return jsonFailure(
        context,
        CLI_FAILURE_CODES.CONFIG_INVALID,
        `the environment is invalid (${result.issues.length} issue(s))`,
        EXIT.failure,
        { phase: 'environment', issues: result.issues },
      );
    context.stderr(
      `${path}: file OK, environment INVALID (${result.issues.length} issue(s))\n`,
    );
    for (const issue of result.issues) context.stderr(issueLine(issue));
    return EXIT.failure;
  }
  const { origins, lines, data } = sellerSummary(parsed.config, result.origins);
  if (json)
    return jsonSuccess(context, {
      version: parsed.config.version,
      ...data,
      effective: origins.map((origin) => ({
        setting: origin.setting,
        value: settingValue(result.settings, origin),
        source: origin.source,
        name:
          origin.source === NODE_CONFIG_SOURCES.DEFAULT ? null : origin.name,
      })),
      offers: result.settings.offers.map(
        ({ promotionBudgetUsdMicros: _budget, cost: _cost, ...offer }) => offer,
      ),
      secrets: result.secrets.map((secret) => ({
        path: secret.path,
        variable: secret.env,
        present: secret.present,
      })),
      warnings: [...parsed.warnings, ...result.warnings].map((warning) => ({
        code: warning.code,
        path: warning.path,
      })),
    });
  context.stdout(
    `${path}: OK (version ${parsed.config.version})\nEffective settings:\n`,
  );
  for (const line of lines) context.stdout(line);
  for (const origin of origins)
    context.stdout(settingLine(result.settings, origin));
  context.stdout(`Offers: ${result.settings.offers.length}\n`);
  result.settings.offers.forEach((entry, index) =>
    context.stdout(offerLine(entry, index)),
  );
  context.stdout('Secrets (environment variable names only):\n');
  for (const secret of result.secrets)
    context.stdout(
      `  ${secret.path.padEnd(COLUMN)} ${secret.env}  ${secret.present ? 'set' : 'not set'}\n`,
    );
  return EXIT.ok;
}

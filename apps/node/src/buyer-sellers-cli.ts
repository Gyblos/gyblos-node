import { parseArgs } from 'node:util';

import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { BUYER_SETTINGS_MESSAGES } from '@gyblos/buyer/constants';
import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerTransport, discoveryFeed } from '@gyblos/config/network';
import {
  DISCOVERY_ERROR_CODES,
  DiscoveryError,
  fetchModels,
  fetchSellers,
  type DiscoveredSeller,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';

import { settingsFailure } from './buyer-home-failure';
import { CLI_FAILURE_CODES } from './cli-constants';
import { SELLERS_ERRORS } from './cli-failure';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { EXIT, ID_PREFIX_CHARS } from './constants';

const USAGE = 'Usage: gyblos buyer sellers [--model <id>] [--json]\n';
const SHOWN_MODELS = 20;

interface SellerRow {
  nodeId: string;
  owner: string;
  state: string;
  source: 'index' | 'config';
  pinned: boolean;
  models: {
    modelId: string;
    inputAtomic: string;
    outputAtomic: string;
    free: boolean;
  }[];
}

function indexRows(
  sellers: DiscoveredSeller[],
  model: string,
  chosen: boolean,
  pinnedNodeId: string | undefined,
): SellerRow[] {
  return sellers.flatMap((seller) => {
    const catalog = seller.catalog;
    const compatible = catalog.models.filter(supportsBaseProfile);
    if (!compatible.some((listing) => listing.modelId === model)) return [];
    const models = compatible
      .filter((listing) => !chosen || listing.modelId === model)
      .map((listing) => ({
        modelId: listing.modelId,
        inputAtomic: listing.pricing.inputAtomicPerMtok,
        outputAtomic: listing.pricing.outputAtomicPerMtok,
        free:
          listing.pricing.inputAtomicPerMtok === '0' &&
          listing.pricing.outputAtomicPerMtok === '0',
      }));
    return {
      nodeId: catalog.nodeId,
      owner: catalog.owner,
      state: seller.presence.state,
      source: 'index' as const,
      pinned: pinnedNodeId === catalog.nodeId,
      models,
    };
  });
}

function configRows(
  config: Awaited<ReturnType<typeof loadBuyerSelectionConfig>>,
): SellerRow[] {
  if (!config) return [];
  return config.sellers.map((seller) => ({
    nodeId: seller.nodeId,
    owner: seller.owner,
    state: 'configured',
    source: 'config' as const,
    pinned: config.pinnedNodeId === seller.nodeId,
    models: [],
  }));
}

const usdc = (atomic: string) => atomicToUsdc(BigInt(atomic));

async function servedModels(
  index: Parameters<typeof fetchModels>[0],
): Promise<string> {
  const models = await fetchModels(index).catch(() => undefined);
  if (!models)
    return ' The list of served models could not be read; try again later.';
  if (models.length === 0) return '';
  const more = models.length - SHOWN_MODELS;
  return ` Models served now: ${models.slice(0, SHOWN_MODELS).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
}

function filterNote(
  model: string,
  {
    found,
    configured,
    incompatible,
    chosen,
  }: {
    found: boolean;
    configured: boolean;
    incompatible: boolean;
    chosen: boolean;
  },
) {
  if (found)
    return chosen
      ? undefined
      : `These are the sellers of ${model}, the model in your settings. To see another model, run \`gyblos buyer sellers --model <id>\`.`;
  const none = incompatible
    ? `The buyer found no compatible seller of ${model} in the discovery index.`
    : configured
      ? `The discovery index lists no seller of ${model} right now.`
      : `No seller serves ${model} right now.`;
  return chosen
    ? none
    : `${none} It is the model in your settings; to see another, run \`gyblos buyer sellers --model <id>\`.`;
}

function textRows(rows: SellerRow[]): string {
  const lines = [
    'nodeId    owner     state  source  pinned  model  in USDC/Mtok  out USDC/Mtok  price',
  ];
  for (const row of rows) {
    if (row.models.length === 0) {
      lines.push(
        `${row.nodeId.slice(0, ID_PREFIX_CHARS)}  ${row.owner.slice(0, ID_PREFIX_CHARS)}  ${row.state}  ${row.source}  ${row.pinned ? 'yes' : '-'}  -  -  -  -`,
      );
      continue;
    }
    for (const model of row.models) {
      lines.push(
        `${row.nodeId.slice(0, ID_PREFIX_CHARS)}  ${row.owner.slice(0, ID_PREFIX_CHARS)}  ${row.state}  ${row.source}  ${row.pinned ? 'yes' : '-'}  ${model.modelId}  ${usdc(model.inputAtomic)}  ${usdc(model.outputAtomic)}  ${model.free ? 'free' : 'paid'}`,
      );
    }
  }
  return lines.join('\n') + '\n';
}

function parseSellersArgs(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        model: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch {
    return undefined;
  }
}

function usageFailure(
  output: { stdout: (text: string) => void },
  err: (text: string) => void,
  json: boolean,
) {
  if (json)
    return jsonFailure(
      output,
      CLI_FAILURE_CODES.USAGE,
      'the command line was not understood',
      EXIT.failure,
      { code: SELLERS_ERRORS.USAGE, usage: USAGE },
    );
  err(USAGE);
  return EXIT.failure;
}

function missingConfig(
  output: { stdout: (text: string) => void },
  err: (text: string) => void,
  json: boolean,
) {
  const cause = BUYER_SETTINGS_MESSAGES.INIT_REQUIRED;
  if (json)
    return jsonFailure(
      output,
      CLI_FAILURE_CODES.CONFIG_MISSING,
      cause,
      EXIT.failure,
      { code: SELLERS_ERRORS.CONFIG },
    );
  err(cause + '\n');
  return EXIT.failure;
}

export async function main(
  argv: readonly string[] = [],
  deps: {
    environment?: HomeEnvironment;
    fetchImpl?: DiscoveryFetch;
    now?: () => number;
    out?: (text: string) => void;
    err?: (text: string) => void;
  } = {},
): Promise<number | undefined> {
  const out = deps.out ?? ((text: string) => console.log(text));
  const err = deps.err ?? ((text: string) => console.error(text));
  const output = { stdout: out };
  const parsed = parseSellersArgs(argv);
  if (!parsed) return usageFailure(output, err, jsonRequested(argv));
  const environment = deps.environment ?? process.env;
  let config: Awaited<ReturnType<typeof loadBuyerSelectionConfig>>;
  try {
    config = await loadBuyerSelectionConfig(environment);
  } catch (error) {
    const invalid = await settingsFailure(error, environment);
    if (invalid) {
      if (parsed.values.json)
        return jsonFailure(output, invalid.entry, invalid.cause, EXIT.failure, {
          code: invalid.code,
        });
      err(invalid.cause);
      return 1;
    }
  }
  if (!config) return missingConfig(output, err, parsed.values.json);
  const chosen = parsed.values.model !== undefined;
  const model = parsed.values.model ?? config.request.selection.modelId;
  const rows = [...configRows(config)];
  let degraded = false;
  let note: string | undefined;
  if (config.discovery) {
    const index = {
      baseUrl: config.discovery.baseUrl,
      fetch: deps.fetchImpl ?? fetch,
      ...discoveryFeed({ transport: buyerTransport(environment) }),
    };
    try {
      const { sellers } = await fetchSellers({
        ...index,
        model,
        now: deps.now ?? Date.now,
      });
      const matches = indexRows(sellers, model, chosen, config.pinnedNodeId);
      rows.push(...matches);
      const incompatible = sellers.length > 0 && matches.length === 0;
      note = filterNote(model, {
        found: matches.length > 0,
        configured: config.sellers.length > 0,
        incompatible,
        chosen,
      });
      if (note && !incompatible && !parsed.values.json)
        note += await servedModels(index);
    } catch (error) {
      if (
        chosen &&
        error instanceof DiscoveryError &&
        error.code === DISCOVERY_ERROR_CODES.INVALID_INPUT
      )
        return usageFailure(output, err, parsed.values.json);
      degraded = true;
      err(
        'the discovery index could not be read; showing configured sellers only\n',
      );
    }
  }
  if (parsed.values.json)
    return jsonSuccess(output, { model, sellers: rows, degraded });
  out(
    (rows.length > 0 || !note ? textRows(rows) : '') +
      (note ? note + '\n' : ''),
  );
  return undefined;
}

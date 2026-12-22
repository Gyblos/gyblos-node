import { parseArgs } from 'node:util';

import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { chainForCaip2 } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import {
  DISCOVERY_ERROR_CODES,
  DiscoveryError,
  fetchSellers,
  type DiscoveredSeller,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';

import { settingsFailure } from './buyer-home-failure';
import { CLI_FAILURE_CODES } from './cli-constants';
import { SELLERS_ERRORS } from './cli-failure';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { EXIT, ID_PREFIX_CHARS } from './constants';

const USAGE = 'Usage: gyblos buyer sellers [--model <id>] [--json]\n';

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
  model: string | undefined,
  pinnedNodeId: string | undefined,
): SellerRow[] {
  return sellers.map((seller) => {
    const catalog = seller.catalog;
    const models = catalog.models
      .filter((listing) => model === undefined || listing.modelId === model)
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

function textRows(rows: SellerRow[]): string {
  const lines = [
    'nodeId    owner     state  source  pinned  model  in/Mtok  out/Mtok  price',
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
        `${row.nodeId.slice(0, ID_PREFIX_CHARS)}  ${row.owner.slice(0, ID_PREFIX_CHARS)}  ${row.state}  ${row.source}  ${row.pinned ? 'yes' : '-'}  ${model.modelId}  ${model.inputAtomic}  ${model.outputAtomic}  ${model.free ? 'free' : 'paid'}`,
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
  if (!config) {
    if (parsed.values.json)
      return jsonFailure(
        output,
        CLI_FAILURE_CODES.CONFIG_MISSING,
        'the buyer config.toml is missing or unreadable; run `gyblos buyer init` first.',
        EXIT.failure,
        { code: SELLERS_ERRORS.CONFIG },
      );
    err(
      'the buyer config.toml is missing or unreadable; run `gyblos buyer init` first.\n',
    );
    return 1;
  }
  const model = parsed.values.model ?? config.request.selection.modelId;
  const rows = [...configRows(config)];
  let degraded = false;
  const baseUrl =
    config.discovery?.baseUrl ??
    chainForCaip2(config.request.network)?.discoveryUrl;
  if (config.discovery && baseUrl) {
    try {
      const result = await fetchSellers({
        baseUrl,
        model,
        fetch: deps.fetchImpl ?? fetch,
        now: deps.now ?? Date.now,
      });
      rows.push(
        ...indexRows(result.sellers, parsed.values.model, config.pinnedNodeId),
      );
    } catch (error) {
      if (
        parsed.values.model !== undefined &&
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
  out(textRows(rows));
  return undefined;
}

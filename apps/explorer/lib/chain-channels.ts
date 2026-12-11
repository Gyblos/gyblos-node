import {
  chainChannelsUrl,
  parseChainChannels,
  type BuyerChannel,
} from './chain-channels-shape';
import type { ExplorerNetwork } from './config';
import { CHAIN_CHANNELS } from './constants';
import { fetchJson } from './fetch-json';
import { tablePager, type ExplorerQuery } from './paging';
import { SourceShapeError } from './validate';

function pageOfChannels(
  requested: number,
  total: number,
  rows: BuyerChannel[],
) {
  const start = (requested - 1) * CHAIN_CHANNELS.pageRows;
  return {
    rows,
    requested,
    page: requested,
    pages: Math.max(1, Math.ceil(total / CHAIN_CHANNELS.pageRows)),
    total,
    first: start + 1,
    last: start + rows.length,
  };
}

export async function getChannelTable(
  query: ExplorerQuery,
  payer: string,
  network: ExplorerNetwork,
) {
  const requested = query.pages.channels ?? 1;
  try {
    const body = parseChainChannels(
      await fetchJson(
        chainChannelsUrl(network.collectorUrl, payer, requested),
        'collector payer channels',
      ),
    );
    if (
      body.page !== requested ||
      body.channels.length > CHAIN_CHANNELS.pageRows
    )
      throw new SourceShapeError('channels.page');
    const page = pageOfChannels(requested, body.total, body.channels);
    return {
      channels: body.channels,
      error: null,
      pager: tablePager(query, 'channels', page),
    };
  } catch (error) {
    return {
      channels: [],
      error:
        error instanceof Error ? error.message : 'payer channels unavailable',
      pager: tablePager(query, 'channels', pageOfChannels(1, 0, [])),
    };
  }
}

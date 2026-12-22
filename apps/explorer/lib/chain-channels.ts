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
  current: number,
  total: number,
  rows: BuyerChannel[],
) {
  const start = (current - 1) * CHAIN_CHANNELS.pageRows;
  return {
    rows,
    requested,
    page: current,
    pages: Math.max(1, Math.ceil(total / CHAIN_CHANNELS.pageRows)),
    total,
    first: start + 1,
    last: start + rows.length,
  };
}

async function readPage(payer: string, page: number, network: ExplorerNetwork) {
  const body = parseChainChannels(
    await fetchJson(
      chainChannelsUrl(network.collectorUrl, payer, page),
      'collector payer channels',
    ),
  );
  if (body.payer !== payer || body.page !== page)
    throw new SourceShapeError('channels.page');
  return body;
}

export async function getChannelTable(
  query: ExplorerQuery,
  payer: string,
  network: ExplorerNetwork,
) {
  const requested = query.pages.channels ?? 1;
  try {
    let body = await readPage(payer, requested, network);
    if (
      requested > 1 &&
      body.total <= (requested - 1) * CHAIN_CHANNELS.pageRows
    )
      body = await readPage(payer, 1, network);
    const page = pageOfChannels(
      requested,
      body.page,
      body.total,
      body.channels,
    );
    if (
      page.page > page.pages ||
      body.channels.length !==
        Math.min(CHAIN_CHANNELS.pageRows, body.total - (page.first - 1))
    )
      throw new SourceShapeError('channels.page');
    return {
      channels: body.channels,
      total: body.total,
      error: null,
      pager: tablePager(query, 'channels', page),
    };
  } catch (error) {
    return {
      channels: [],
      total: null,
      error:
        error instanceof Error ? error.message : 'payer channels unavailable',
      pager: tablePager(query, 'channels', pageOfChannels(1, 1, 0, [])),
    };
  }
}

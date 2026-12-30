import { DISCOVERY_ERROR_CODES, fetchSellers } from '@gyblos/discovery-http';
import {
  SELLER_TRANSPORT_MODES,
  type SellerTransportMode,
} from '@gyblos/node/constants';

import { urlOrigin } from './cli-format';
import { LISTING } from './cli-next';
import { line, type DiscoveryDocument } from './cli-status-document';
import { githubLine } from './cli-status-github';
import { uptimeLine } from './cli-status-uptime';
import { STATUS } from './constants';
import type { discoverySettings } from './seller-home';
import type { DaemonStatus } from './status';
import type { StatusSystem } from './status-system';

const LISTED = 'listed in the index';
const NOT_FOUND = 'not found in the index';

const INDEX_LOOKUP = {
  ABSENT: 'absent',
  TRUNCATED: 'truncated',
} as const;

async function lookUp(
  system: StatusSystem,
  baseUrl: string,
  model: string,
  nodeId: string,
  mode: SellerTransportMode | undefined,
) {
  let cursor: string | undefined;
  for (let page = 0; page < STATUS.maxIndexPages; page++) {
    const result = await fetchSellers({
      baseUrl,
      model,
      ...(mode === SELLER_TRANSPORT_MODES.HTTPS && { https: true }),
      ...(mode === SELLER_TRANSPORT_MODES.BOTH && { auto: true }),
      fetch: system.fetch,
      now: system.now,
      timeoutMs: STATUS.indexTimeoutMs,
      limit: STATUS.indexPageSize,
      cursor,
    });
    const entry = result.sellers.find((item) => item.catalog.nodeId === nodeId);
    if (entry) return { found: entry.presence.issuedAt };
    if (!result.next) return INDEX_LOOKUP.ABSENT;
    cursor = result.next;
  }
  return INDEX_LOOKUP.TRUNCATED;
}

async function indexListing(
  system: StatusSystem,
  baseUrl: string,
  models: ReadonlySet<string>,
  nodeId: string,
  mode: SellerTransportMode | undefined,
) {
  if (!models.size) return { text: 'not looked up: no offer is serving yet' };
  let unreachable = false;
  let truncated = false;
  for (const model of models) {
    try {
      const found = await lookUp(system, baseUrl, model, nodeId, mode);
      if (typeof found === 'object')
        return { text: LISTED, presenceAt: found.found };
      if (found === INDEX_LOOKUP.TRUNCATED) truncated = true;
    } catch {
      unreachable = true;
    }
  }
  if (unreachable) return { text: 'index unreachable' };
  return {
    text: truncated
      ? `not in the first ${STATUS.maxIndexPages * STATUS.indexPageSize} sellers of the index`
      : NOT_FOUND,
  };
}

const PUBLISH_HINTS: Readonly<Record<string, string>> = {
  [DISCOVERY_ERROR_CODES.PUBLISH_NOT_ALLOWED]:
    'the index does not accept this identity yet: run `gyblos seller register`',
};
const publishHint = (code: string) =>
  Object.hasOwn(PUBLISH_HINTS, code) ? ` (${PUBLISH_HINTS[code]})` : '';

export async function discoveryLine(
  online: boolean,
  system: StatusSystem,
  discovery: Awaited<ReturnType<typeof discoverySettings>>,
  status: DaemonStatus | undefined,
  nodeId: string,
): Promise<DiscoveryDocument> {
  if (!discovery)
    return {
      text: 'configuration invalid; run `gyblos doctor`',
      listing: LISTING.UNKNOWN,
      configInvalid: true,
    };
  if (!discovery.publish)
    return {
      text: 'off',
      listing: LISTING.OFF,
      publish: false,
      url: urlOrigin(discovery.url),
    };
  const refused = status?.publicationError;
  const on = `on (${urlOrigin(discovery.url)})${
    refused ? `; publishing refused: ${refused}${publishHint(refused)}` : ''
  }`;
  if (!online) return { text: on, listing: LISTING.UNCHECKED };
  const models = new Set(
    (status?.offers ?? [])
      .filter((offer) => offer.listed)
      .map((offer) => offer.modelId),
  );
  const found = await indexListing(
    system,
    discovery.url,
    models,
    nodeId,
    status?.transportMode,
  );
  return {
    text: `${on}; ${found.text}`,
    publish: true,
    url: urlOrigin(discovery.url),
    refused: refused ?? null,
    online,
    listing:
      found.text === LISTED
        ? LISTING.LISTED
        : found.text === NOT_FOUND
          ? LISTING.ABSENT
          : LISTING.UNKNOWN,
    ...(models.size
      ? {
          github: await githubLine(system, discovery.url, nodeId),
          uptime: await uptimeLine(
            system,
            discovery.url,
            nodeId,
            'presenceAt' in found && found.presenceAt !== undefined
              ? { listed: true, at: found.presenceAt }
              : { listed: false, absent: found.text === NOT_FOUND },
          ),
        }
      : {}),
  };
}

export function indexLines(listing: DiscoveryDocument) {
  return [
    'uptime' in listing && listing.uptime ? line('uptime', listing.uptime) : '',
    'github' in listing && listing.github ? line('github', listing.github) : '',
  ].join('');
}

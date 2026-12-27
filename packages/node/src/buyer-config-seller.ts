import { parseHttpsOrigin } from '@gyblos/protocol/https-peer';

import { array, fail, text, type Table } from './config-toml-values';

export function sellerRoutesFromToml(row: Table) {
  const relayUrl = row.relay_url === undefined ? null : text(row.relay_url);
  const directAddresses =
    row.https_origin !== undefined && row.direct_addresses === undefined
      ? []
      : array(row.direct_addresses).map(text);
  return {
    relayUrl,
    directAddresses,
    ...sellerHttpsSettings(
      row.https_origin,
      row.iroh_available,
      relayUrl,
      directAddresses,
    ),
  };
}

export function sellerHttpsSettings(
  origin: unknown,
  iroh: unknown,
  relay: string | null,
  direct: readonly unknown[],
): { httpsOrigin?: string; irohAvailable?: true } {
  if (iroh !== undefined && (iroh !== true || origin === undefined)) fail();
  if (origin === undefined) return {};
  try {
    const httpsOrigin = parseHttpsOrigin(origin);
    return iroh || relay || direct.length
      ? { httpsOrigin, irohAvailable: true }
      : { httpsOrigin };
  } catch {
    return fail();
  }
}

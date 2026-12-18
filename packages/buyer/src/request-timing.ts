// Buyer-side timing labels: the relay a route used, as a closed token. Measurements carry no addresses.
import { IROH_RELAYS } from '@gyblos/config/network';
import { REQUEST_TIMING } from '@gyblos/node/constants';

// Positions follow IROH_RELAYS.urls; any other relay is reported as `other`.
const NAMED_RELAYS = [REQUEST_TIMING.relays.NA1, REQUEST_TIMING.relays.NA2];

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

export function relayTimingLabel(url: string | null | undefined): string {
  const origin = url ? originOf(url) : undefined;
  if (origin === undefined) return REQUEST_TIMING.relays.OTHER;
  const index = IROH_RELAYS.urls.findIndex(
    (named) => originOf(named) === origin,
  );
  return NAMED_RELAYS[index] ?? REQUEST_TIMING.relays.OTHER;
}

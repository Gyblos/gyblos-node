import { cookies } from 'next/headers';
import { cache } from 'react';

import { NETWORK } from './constants';
import { mainnetOpen, requestedNetwork } from './network';

export const requestNetwork = cache(async () => {
  const open = mainnetOpen(process.env[NETWORK.mainnetVariable]);
  const cookie = (await cookies()).get(NETWORK.cookie)?.value;
  return { network: requestedNetwork(cookie, open), mainnetOpen: open };
});

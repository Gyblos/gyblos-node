import { cookies } from 'next/headers';
import { cache } from 'react';

import { mainnetOpen, requestedNetwork } from './config';
import { NETWORK } from './constants';

export const requestNetwork = cache(async () => {
  const open = mainnetOpen(process.env[NETWORK.mainnetVariable]);
  const cookie = (await cookies()).get(NETWORK.cookie)?.value;
  return { network: requestedNetwork(cookie, open), mainnetOpen: open };
});

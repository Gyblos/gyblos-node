import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import {
  channelOpensWith,
  shortWalletNotice,
  shortWalletRefreshed,
} from './model';

export function shortWalletStatus(
  balanceAtomic: string,
  depositAtomic: string,
  network: string,
) {
  return channelOpensWith(balanceAtomic, depositAtomic)
    ? { enough: true, text: shortWalletRefreshed(balanceAtomic, network) }
    : {
        enough: false,
        text: shortWalletNotice(
          BATCH_SESSION_DEFAULTS.minDepositAtomic,
          balanceAtomic,
          network,
        ),
      };
}

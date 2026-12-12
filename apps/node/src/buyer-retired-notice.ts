import {
  RETIRED_CHANNEL_KEYS,
  type RetiredChannelKey,
} from '@gyblos/node/buyer-init-constants';

const NOTICES: Record<RetiredChannelKey, string> = {
  [RETIRED_CHANNEL_KEYS.CHANNEL_ID]: 'Removed the retired channel_id setting.',
  [RETIRED_CHANNEL_KEYS.TOTAL_DEPOSIT]:
    'Removed the retired total_deposit_usdc setting. The continue limit (continue_budget_usdc, default 5 USDC) now bounds open deposits.',
};

export function reportRetiredSettings(
  removed: readonly RetiredChannelKey[],
  write: (line: string) => void = (line) => console.log(line),
) {
  for (const key of removed) write(NOTICES[key]);
}

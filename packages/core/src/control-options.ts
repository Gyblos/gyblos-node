import {
  CACHE_USAGE_OPTION,
  CONTROL_METERING_MODES,
} from '@gyblos/protocol/constants';
import type { OfferQuery } from '@gyblos/protocol/control-types';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import type { QuoteModel } from './control-quotes';

export function agreedOptions(
  { params }: OfferQuery,
  model: QuoteModel,
  blockWindow: number | undefined,
) {
  const options = params.options?.filter((asked) => {
    if (asked === CACHE_USAGE_OPTION) return model.cacheUsage === true;
    if (asked === SESSION_BLOCKS.windowOption)
      return (
        blockWindow !== undefined &&
        !params.tools &&
        model.meteringMode === CONTROL_METERING_MODES.RECOUNTED
      );
    return model.options?.some((option) => option === asked);
  });
  return {
    ...(options?.length && { options }),
    ...(options?.includes(SESSION_BLOCKS.windowOption) && { blockWindow }),
  };
}

import { cache } from 'react';

import { rollingWindow, windowSlots, type RangeDays } from './range';
import { requestNow } from './request-now';
import { requestTimeZone } from './request-time-zone';

export const requestWindow = cache(async (days: RangeDays) => {
  const { format } = await requestTimeZone();
  const now = requestNow();
  const window = rollingWindow(days, now, format.zone);
  return {
    now,
    format,
    window,
    slots: windowSlots(window, days, format.zone, now),
  };
});

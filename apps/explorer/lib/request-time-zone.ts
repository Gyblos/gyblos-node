import { cookies } from 'next/headers';
import { cache } from 'react';

import { TIME_ZONE } from './constants';
import { zoneFormat } from './format';
import { effectiveZone, parseTimeZone } from './time-zone';

export const requestTimeZone = cache(async () => {
  const preference = parseTimeZone(
    (await cookies()).get(TIME_ZONE.cookie)?.value,
  );
  return { preference, format: zoneFormat(effectiveZone(preference)) };
});

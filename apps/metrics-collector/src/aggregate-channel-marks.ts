import { and, eq, gte, inArray, isNotNull, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import type { CollectorDatabase } from './d1-client';
import { aggDirtyDays, receipts } from './schema';
import { chainChannels } from './schema-chain';
import { dayOf } from './sql-primitives';

type Day = (value: ReturnType<typeof dayOf>) => { day: SQL.Aliased<string> };

export function channelMarks(
  database: CollectorDatabase,
  day: Day,
  since: number,
) {
  const receiptDay = dayOf(receipts.sellerReceivedAt);
  const sameChannel = alias(receipts, 'same_channel');
  return [
    database
      .insert(aggDirtyDays)
      .select(
        database
          .selectDistinct(day(receiptDay))
          .from(receipts)
          .innerJoin(
            chainChannels,
            eq(chainChannels.channel, receipts.channelId),
          )
          .where(
            and(gte(chainChannels.updatedAt, since), isNotNull(receiptDay)),
          ),
      )
      .onConflictDoNothing(),
    database
      .insert(aggDirtyDays)
      .select(
        database
          .selectDistinct(day(receiptDay))
          .from(receipts)
          .where(
            and(
              inArray(
                receipts.channelId,
                database
                  .selectDistinct({ channel: sameChannel.channelId })
                  .from(sameChannel)
                  .where(
                    and(
                      gte(sameChannel.updatedAt, since),
                      isNotNull(sameChannel.channelId),
                    ),
                  ),
              ),
              isNotNull(receiptDay),
            ),
          ),
      )
      .onConflictDoNothing(),
  ];
}

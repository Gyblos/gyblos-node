import { eq } from 'drizzle-orm';

import { AGGREGATES } from './constants';
import type { CollectorDatabase } from './d1-client';
import { dayBounds, type DayBounds } from './days';
import type { aggChainDirtyDays, aggDirtyDays } from './schema';

export async function processDirtyDays(
  database: CollectorDatabase,
  table: typeof aggDirtyDays | typeof aggChainDirtyDays,
  dirty: { day: string }[],
  result: { days: string[]; failed: string[]; more: boolean },
  batchForDay: (bounds: DayBounds) => Parameters<CollectorDatabase['batch']>[0],
): Promise<void> {
  result.more = dirty.length > AGGREGATES.maxDaysPerRun;
  for (const { day } of dirty.slice(0, AGGREGATES.maxDaysPerRun)) {
    const bounds = dayBounds(day);
    try {
      if (!bounds) await database.delete(table).where(eq(table.day, day));
      else {
        await database.batch(batchForDay(bounds));
        result.days.push(day);
      }
    } catch {
      result.failed.push(day);
    }
  }
}

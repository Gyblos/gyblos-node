import { PUBLIC_RECORD_KINDS } from '@gyblos/protocol/constants';

import type { StoredEntry } from './storage';

interface RecordTables<Row> {
  catalogs: Map<string, Row>;
  presence: Map<string, Row>;
}

export function memoryRenewals<Row, Tables extends RecordTables<Row>>(
  tables: Tables & RecordTables<Row>,
  withdrawals: Map<string, Row>,
  listed: (tables: Tables, nodeId: string, now: number) => boolean,
) {
  const { catalogs, presence } = tables;
  const waiting = new Map<string, Row>();
  return {
    waiting,
    current: (nodeId: string) => waiting.get(nodeId) ?? catalogs.get(nodeId),
    apply({ kind, nodeId, admission }: StoredEntry, row: Row) {
      if (kind === PUBLIC_RECORD_KINDS.CATALOG) {
        waiting.set(nodeId, row);
        if (listed(tables, nodeId, admission.now)) return;
      }
      const renewed = waiting.get(nodeId);
      if (renewed) catalogs.set(nodeId, renewed);
      waiting.delete(nodeId);
      presence.delete(nodeId);
      if (kind === PUBLIC_RECORD_KINDS.PRESENCE) presence.set(nodeId, row);
      if (kind === PUBLIC_RECORD_KINDS.WITHDRAWAL) withdrawals.set(nodeId, row);
    },
  };
}

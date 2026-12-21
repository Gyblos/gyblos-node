import { PUBLIC_RECEIPT_STATUSES } from '@gyblos/core/constants';
import { GITHUB_CLAIM_STATES } from '@gyblos/discovery-index/constants';
import { CREDIT_RESERVATION_STATES } from '@gyblos/free-credits/constants';
import { RECEIPT_OUTCOMES } from '@gyblos/protocol/constants';

import { GROWTH_ERRORS, GROWTH_REPORT } from './constants';
import { GrowthReportError } from './errors';
import type {
  BuyerLink,
  FreeUseGroup,
  ReceiptGroup,
  SellerClaim,
} from './metrics';

const quoted = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

const weekOf = (column: string) =>
  `((${column} + ${GROWTH_REPORT.mondayOffsetMs}) / ${GROWTH_REPORT.weekMs}) * ${GROWTH_REPORT.weekMs} - ${GROWTH_REPORT.mondayOffsetMs}`;

export const RECEIPT_SQL = `SELECT buyer_node_id AS buyerNodeId, seller_node_id AS sellerNodeId, payer, paid, ${weekOf('seller_received_at')} AS week, COUNT(*) AS receipts FROM collector_receipts WHERE status IN (${quoted([PUBLIC_RECEIPT_STATUSES.BILATERAL, PUBLIC_RECEIPT_STATUSES.SELLER_ONLY])}) AND outcome = '${RECEIPT_OUTCOMES.COMPLETED}' GROUP BY buyerNodeId, sellerNodeId, payer, paid, week`;

export const linkSql = (now: number) =>
  `SELECT DISTINCT node, account FROM buyer_sessions WHERE expiry > ${now}`;

export const FREE_USE_SQL = `SELECT claims.github_user_id AS account, ${weekOf('reservations.updated_at')} AS week, COUNT(*) AS uses FROM credit_reservations AS reservations JOIN credit_claims AS claims ON claims.grant_id = reservations.grant_id WHERE reservations.state = '${CREDIT_RESERVATION_STATES.REPORTED}' GROUP BY account, week`;

export const CLAIM_SQL = `SELECT node_id AS nodeId, account AS login FROM discovery_github_claims WHERE state = '${GITHUB_CLAIM_STATES.VERIFIED}' AND account IS NOT NULL`;

type Row = Record<string, unknown>;

const refusal = () => new GrowthReportError(GROWTH_ERRORS.wranglerOutput);

function text(row: Row, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw refusal();
  return value;
}

function nullableText(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  return text(row, key);
}

function integer(row: Row, key: string): number {
  const value = row[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw refusal();
  return value;
}

export function receiptGroups(rows: Row[]): ReceiptGroup[] {
  return rows.map((row) => ({
    buyerNodeId: text(row, 'buyerNodeId'),
    sellerNodeId: text(row, 'sellerNodeId'),
    payer: nullableText(row, 'payer'),
    paid: integer(row, 'paid') === 1,
    week: integer(row, 'week'),
    receipts: integer(row, 'receipts'),
  }));
}

export function freeUseGroups(rows: Row[]): FreeUseGroup[] {
  return rows.map((row) => ({
    account: String(integer(row, 'account')),
    week: integer(row, 'week'),
    uses: integer(row, 'uses'),
  }));
}

export function buyerLinks(rows: Row[]): BuyerLink[] {
  return rows.map((row) => ({
    node: text(row, 'node'),
    account: text(row, 'account'),
  }));
}

export function sellerClaims(rows: Row[]): SellerClaim[] {
  return rows.map((row) => ({
    nodeId: text(row, 'nodeId'),
    login: text(row, 'login'),
  }));
}

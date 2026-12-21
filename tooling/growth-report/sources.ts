import { PUBLIC_RECEIPT_STATUSES } from '@gyblos/core/constants';
import { GITHUB_CLAIM_STATES } from '@gyblos/discovery-index/constants';
import { CREDIT_RESERVATION_STATES } from '@gyblos/free-credits/constants';
import { CONTROL_LIMITS, RECEIPT_OUTCOMES } from '@gyblos/protocol/constants';
import {
  bytesHex,
  publicAddressBytes,
} from '@gyblos/protocol/public-validation';

import { GROWTH_ERRORS, GROWTH_REPORT } from './constants';
import { GrowthReportError } from './errors';
import type {
  BuyerLink,
  FreeUseGroup,
  ReceiptGroup,
  SellerClaim,
} from './metrics';
import type { ListedOffer, PaidPriceGroup } from './prices';

const quoted = (values: readonly string[]) =>
  values.map((value) => `'${value}'`).join(', ');

const weekOf = (column: string) =>
  `((${column} + ${GROWTH_REPORT.mondayOffsetMs}) / ${GROWTH_REPORT.weekMs}) * ${GROWTH_REPORT.weekMs} - ${GROWTH_REPORT.mondayOffsetMs}`;

const COUNTED_RECEIPTS = `status IN (${quoted([PUBLIC_RECEIPT_STATUSES.BILATERAL, PUBLIC_RECEIPT_STATUSES.SELLER_ONLY])}) AND outcome = '${RECEIPT_OUTCOMES.COMPLETED}'`;

const SELLER_OUTPUT_PRICE = `json_extract(receipt_json, '$.seller.record.pricing.prices.outputAtomicPerMtok')`;

export const RECEIPT_SQL = `SELECT buyer_node_id AS buyerNodeId, seller_node_id AS sellerNodeId, payer, paid, ${weekOf('seller_received_at')} AS week, COUNT(*) AS receipts FROM collector_receipts WHERE ${COUNTED_RECEIPTS} GROUP BY buyerNodeId, sellerNodeId, payer, paid, week`;

export const linkSql = (now: number) =>
  `SELECT DISTINCT node, account FROM buyer_sessions WHERE expiry > ${now}`;

export const GRANTEE_SQL =
  'SELECT claims.github_user_id AS account, grants.buyer AS buyer FROM credit_claims AS claims JOIN credit_grants AS grants ON grants.id = claims.grant_id';

export function granteeLinks(rows: Row[]): BuyerLink[] {
  return rows.map((row) => ({
    node: bytesHex(publicAddressBytes(text(row, 'buyer'))),
    account: String(integer(row, 'account')),
  }));
}

export const FREE_USE_SQL = `SELECT claims.github_user_id AS account, ${weekOf('reservations.updated_at')} AS week, COUNT(*) AS uses FROM credit_reservations AS reservations JOIN credit_claims AS claims ON claims.grant_id = reservations.grant_id WHERE reservations.state = '${CREDIT_RESERVATION_STATES.REPORTED}' AND reservations.actual_usd_micros > 0 GROUP BY account, week`;

export const CLAIM_SQL = `SELECT node_id AS nodeId, account AS login FROM discovery_github_claims WHERE state = '${GITHUB_CLAIM_STATES.VERIFIED}' AND account IS NOT NULL`;

export const listingSql = (now: number) =>
  `SELECT offers.model_id AS modelId, periods.node_id AS nodeId, offers.output_atomic AS outputAtomic FROM discovery_catalog_periods AS periods JOIN discovery_catalogs AS catalogs ON catalogs.node_id = periods.node_id JOIN discovery_presence AS presence ON presence.node_id = catalogs.node_id AND presence.catalog_digest = catalogs.digest JOIN discovery_offer_items AS offers ON offers.content_hash = periods.content_hash WHERE periods.ended_at IS NULL AND periods.expires_at > ${now} AND catalogs.expires_at > ${now} AND catalogs.issued_at <= ${now + CONTROL_LIMITS.clockSkewMs} AND presence.expires_at > ${now} AND presence.issued_at <= ${now + CONTROL_LIMITS.clockSkewMs} AND offers.output_atomic <> '0' AND NOT EXISTS (SELECT 1 FROM discovery_withdrawals AS withdrawals WHERE withdrawals.node_id = catalogs.node_id AND withdrawals.catalog_digest = catalogs.digest)`;

export const paidPriceSql = (windowStart: number, windowEnd: number) =>
  `SELECT model_id AS modelId, seller_node_id AS sellerNodeId, buyer_node_id AS buyerNodeId, payer, CAST(${SELLER_OUTPUT_PRICE} AS TEXT) AS outputAtomic, COUNT(*) AS receipts FROM collector_receipts WHERE ${COUNTED_RECEIPTS} AND paid = 1 AND payer IS NOT NULL AND ${SELLER_OUTPUT_PRICE} IS NOT NULL AND seller_received_at >= ${windowStart} AND seller_received_at < ${windowEnd} GROUP BY modelId, sellerNodeId, buyerNodeId, payer, outputAtomic`;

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

export function listedOffers(rows: Row[]): ListedOffer[] {
  return rows.map((row) => ({
    modelId: text(row, 'modelId'),
    nodeId: text(row, 'nodeId'),
    outputAtomic: text(row, 'outputAtomic'),
  }));
}

export function paidPriceGroups(rows: Row[]): PaidPriceGroup[] {
  return rows.map((row) => ({
    modelId: text(row, 'modelId'),
    sellerNodeId: text(row, 'sellerNodeId'),
    buyerNodeId: text(row, 'buyerNodeId'),
    payer: text(row, 'payer'),
    outputAtomic: text(row, 'outputAtomic'),
    receipts: integer(row, 'receipts'),
  }));
}

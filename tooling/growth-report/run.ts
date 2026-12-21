import { GROWTH_ERRORS, GROWTH_REPORT, GROWTH_SOURCES } from './constants';
import {
  loadExclusions,
  privatePath,
  readPrivateExclusions,
} from './exclusions';
import { buildReport, type Report } from './metrics';
import {
  d1Rows,
  type D1Source,
  type D1Target,
  type WranglerRun,
} from './query';
import {
  buyerLinks,
  CLAIM_SQL,
  FREE_USE_SQL,
  freeUseGroups,
  linkSql,
  RECEIPT_SQL,
  receiptGroups,
  sellerClaims,
} from './sources';

export interface GrowthRunOptions {
  env: NodeJS.ProcessEnv;
  now: number;
  repoRoot: string;
  target: D1Target;
  run?: WranglerRun;
}
export function runGrowthReport(_options: GrowthRunOptions): Report {
  throw new Error('not implemented');
}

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

export function runGrowthReport(options: GrowthRunOptions): Report {
  const exclusions = loadExclusions(
    options.env,
    options.repoRoot,
    readPrivateExclusions,
  );
  const creditsConfig = privatePath(
    options.env[GROWTH_REPORT.creditsConfigEnv],
    options.repoRoot,
    GROWTH_ERRORS.creditsConfigUnset,
  );
  const query = (source: D1Source, sql: string) =>
    d1Rows(source, sql, options.target, options.run, options.repoRoot);
  return buildReport({
    now: options.now,
    receipts: receiptGroups(query(GROWTH_SOURCES.collector, RECEIPT_SQL)),
    freeUses: freeUseGroups(
      query({ ...GROWTH_SOURCES.credits, config: creditsConfig }, FREE_USE_SQL),
    ),
    links: buyerLinks(query(GROWTH_SOURCES.buyerAuth, linkSql(options.now))),
    claims: sellerClaims(query(GROWTH_SOURCES.discovery, CLAIM_SQL)),
    exclusions,
  });
}

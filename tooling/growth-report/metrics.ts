import { GROWTH_REPORT } from './constants';
import {
  priceRows,
  type ListedOffer,
  type PaidPriceGroup,
  type PriceRow,
} from './prices';
import type { ReferencePrice } from './reference-prices';
import { weekStartOf } from './weeks';

export interface ReceiptGroup {
  buyerNodeId: string;
  sellerNodeId: string;
  payer: string | null;
  paid: boolean;
  week: number;
  receipts: number;
}

export interface FreeUseGroup {
  account: string;
  week: number;
  uses: number;
}

export interface BuyerLink {
  node: string;
  account: string;
}

export interface SellerClaim {
  nodeId: string;
  login: string;
}

export interface Exclusions {
  nodes: ReadonlySet<string>;
  wallets: ReadonlySet<string>;
  accounts: ReadonlySet<string>;
  logins: ReadonlySet<string>;
}

export interface GrowthInputs {
  now: number;
  receipts: ReceiptGroup[];
  freeUses: FreeUseGroup[];
  grantees: BuyerLink[];
  links: BuyerLink[];
  claims: SellerClaim[];
  exclusions: Exclusions;
  listed: ListedOffer[];
  paid: PaidPriceGroup[];
  references: ReferencePrice[];
}

export interface WeekRow {
  week: number;
  newAccounts: number;
  newNodes: number;
  newPayingWallets: number;
  activeAccounts: number;
  activeNodes: number;
  activeSellers: number;
}

export interface CohortRow {
  cohort: number;
  size: number;
  retained: (number | null)[];
}

export interface Milestones {
  developers: { accounts: number; nodes: number };
  payingWallets: number;
  weeklyUsers: { accounts: number; nodes: number };
  independentSellers: number;
}

export interface Coverage {
  activeNodes: number;
  nodesWithLink: number;
  accounts: number;
  accountsWithLink: number;
}

export interface Report {
  reportWeek: number;
  weeks: WeekRow[];
  accountCohorts: CohortRow[];
  nodeCohorts: CohortRow[];
  milestones: Milestones;
  coverage: Coverage;
  prices: PriceRow[];
}

type WeeksByUnit = Map<string, Set<number>>;

interface Activity {
  nodes: WeeksByUnit;
  sellers: WeeksByUnit;
  wallets: WeeksByUnit;
  accounts: WeeksByUnit;
  accountsByNode: Map<string, Set<string>>;
  linkedAccounts: Set<string>;
}

function addWeek(map: WeeksByUnit, id: string, week: number) {
  const weeks = map.get(id) ?? new Set<number>();
  weeks.add(week);
  map.set(id, weeks);
}

const firstWeek = (weeks: Set<number>) => Math.min(...weeks);

function countFirstIn(map: WeeksByUnit, week: number) {
  return [...map.values()].filter((weeks) => firstWeek(weeks) === week).length;
}

function countActiveIn(map: WeeksByUnit, week: number) {
  return [...map.values()].filter((weeks) => weeks.has(week)).length;
}

function windowWeeks(reportWeek: number, count: number) {
  return Array.from(
    { length: count },
    (_, index) => reportWeek - (count - 1 - index) * GROWTH_REPORT.weekMs,
  );
}

function activeWeeksIn(weeks: Set<number>, window: number[]) {
  return window.filter((week) => weeks.has(week)).length;
}

function cohortsOf(units: WeeksByUnit, reportWeek: number): CohortRow[] {
  const members = new Map<number, string[]>();
  for (const [id, weeks] of units) {
    const first = firstWeek(weeks);
    const ids = members.get(first);
    if (ids) ids.push(id);
    else members.set(first, [id]);
  }
  return [...members.keys()]
    .sort((a, b) => a - b)
    .map((cohort) => {
      const ids = members.get(cohort) ?? [];
      return {
        cohort,
        size: ids.length,
        retained: Array.from(
          { length: GROWTH_REPORT.cohortWeeks + 1 },
          (_, offset) => {
            const week = cohort + offset * GROWTH_REPORT.weekMs;
            if (week > reportWeek) return null;
            return ids.filter((id) => units.get(id)?.has(week)).length;
          },
        ),
      };
    });
}

export function sellerExclusionsOf(
  inputs: Pick<GrowthInputs, 'claims' | 'exclusions'>,
): Set<string> {
  const { exclusions } = inputs;
  const sellers = new Set<string>(exclusions.nodes);
  for (const claim of inputs.claims)
    if (exclusions.logins.has(claim.login)) sellers.add(claim.nodeId);
  return sellers;
}

function activityOf(
  inputs: GrowthInputs,
  reportWeek: number,
  promotional: ReadonlySet<string>,
): Activity {
  const { exclusions } = inputs;
  const sellerExcluded = sellerExclusionsOf(inputs);

  const links = inputs.links.filter(
    (row) =>
      !exclusions.nodes.has(row.node) && !exclusions.accounts.has(row.account),
  );
  const accountsByNode = new Map<string, Set<string>>();
  for (const link of links) {
    const set = accountsByNode.get(link.node) ?? new Set<string>();
    set.add(link.account);
    accountsByNode.set(link.node, set);
  }

  const activity: Activity = {
    nodes: new Map(),
    sellers: new Map(),
    wallets: new Map(),
    accounts: new Map(),
    accountsByNode,
    linkedAccounts: new Set(links.map((link) => link.account)),
  };
  const receipts = inputs.receipts.filter(
    (row) =>
      row.week <= reportWeek &&
      !exclusions.nodes.has(row.buyerNodeId) &&
      !(row.payer !== null && exclusions.wallets.has(row.payer)),
  );
  for (const row of receipts) {
    addWeek(activity.nodes, row.buyerNodeId, row.week);
    if (!sellerExcluded.has(row.sellerNodeId))
      addWeek(activity.sellers, row.sellerNodeId, row.week);
    if (row.paid && row.payer !== null && !promotional.has(row.buyerNodeId))
      addWeek(activity.wallets, row.payer, row.week);
    for (const account of accountsByNode.get(row.buyerNodeId) ?? [])
      addWeek(activity.accounts, account, row.week);
  }
  for (const row of inputs.freeUses)
    if (row.week <= reportWeek && !exclusions.accounts.has(row.account))
      addWeek(activity.accounts, row.account, row.week);
  return activity;
}

function earliestWeekOf(maps: WeeksByUnit[]): number {
  let earliest = Infinity;
  for (const map of maps)
    for (const weeks of map.values())
      earliest = Math.min(earliest, firstWeek(weeks));
  return earliest;
}

function weekRowsOf(activity: Activity, reportWeek: number): WeekRow[] {
  const earliest = earliestWeekOf([
    activity.nodes,
    activity.sellers,
    activity.wallets,
    activity.accounts,
  ]);
  if (earliest === Infinity) return [];
  const rows: WeekRow[] = [];
  for (let week = earliest; week <= reportWeek; week += GROWTH_REPORT.weekMs)
    rows.push({
      week,
      newAccounts: countFirstIn(activity.accounts, week),
      newNodes: countFirstIn(activity.nodes, week),
      newPayingWallets: countFirstIn(activity.wallets, week),
      activeAccounts: countActiveIn(activity.accounts, week),
      activeNodes: countActiveIn(activity.nodes, week),
      activeSellers: countActiveIn(activity.sellers, week),
    });
  return rows;
}

function milestonesOf(activity: Activity, reportWeek: number): Milestones {
  const activeWindow = windowWeeks(reportWeek, GROWTH_REPORT.activeWindowWeeks);
  const sellerWindow = windowWeeks(reportWeek, GROWTH_REPORT.sellerWindowWeeks);
  const weeklyUser = (weeks: Set<number>) =>
    activeWeeksIn(weeks, activeWindow) >= GROWTH_REPORT.activeWeeksRequired;
  return {
    developers: {
      accounts: activity.accounts.size,
      nodes: activity.nodes.size,
    },
    payingWallets: activity.wallets.size,
    weeklyUsers: {
      accounts: [...activity.accounts.values()].filter(weeklyUser).length,
      nodes: [...activity.nodes.values()].filter(weeklyUser).length,
    },
    independentSellers: [...activity.sellers.values()].filter((weeks) =>
      sellerWindow.every((week) => weeks.has(week)),
    ).length,
  };
}

function coverageOf(activity: Activity): Coverage {
  return {
    activeNodes: activity.nodes.size,
    nodesWithLink: [...activity.nodes.keys()].filter((node) =>
      activity.accountsByNode.has(node),
    ).length,
    accounts: activity.accounts.size,
    accountsWithLink: [...activity.accounts.keys()].filter((account) =>
      activity.linkedAccounts.has(account),
    ).length,
  };
}

export function reportWeekOf(now: number): number {
  return weekStartOf(now) - GROWTH_REPORT.weekMs;
}

export function buildReport(inputs: GrowthInputs): Report {
  const reportWeek = reportWeekOf(inputs.now);
  const accounts = new Set(inputs.grantees.map((row) => row.account));
  const promotional = new Set(inputs.grantees.map((row) => row.node));
  for (const link of inputs.links)
    if (accounts.has(link.account)) promotional.add(link.node);
  const activity = activityOf(inputs, reportWeek, promotional);
  return {
    reportWeek,
    weeks: weekRowsOf(activity, reportWeek),
    accountCohorts: cohortsOf(activity.accounts, reportWeek),
    nodeCohorts: cohortsOf(activity.nodes, reportWeek),
    milestones: milestonesOf(activity, reportWeek),
    coverage: coverageOf(activity),
    prices: priceRows({
      listed: inputs.listed,
      paid: inputs.paid.filter((row) => !promotional.has(row.buyerNodeId)),
      references: inputs.references,
      exclusions: inputs.exclusions,
      excludedSellers: sellerExclusionsOf(inputs),
    }),
  };
}

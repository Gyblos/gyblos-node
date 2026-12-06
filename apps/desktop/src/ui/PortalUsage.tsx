import { REMOTE_ACCESS_STATE } from '../remote-access-model';
import { usdcApiAmount as amount } from '../usdc-api-model';
import { DataCell, TableRow } from './DataTable';
import { Facts, Pair, StatePanel } from './Management';
import { Notice } from './Notice';
import type { PortalKeysController } from './Portal';
import { PortalReviewPanel, type RemoteController } from './portal-shared';
import { portalUsageTotals, type PortalUsageTotals } from './portal-usage';
import type { KeyEntry, KeyScope } from './PortalKeysModals';
import { ScrollTable } from './ScrollTable';
import { TONE } from './status-tone';
import { PagePanel } from './UI';

const tokens = (value: number | undefined) =>
  value === undefined ? '—' : value.toLocaleString('en-US');
function UsageTable({
  keys,
  totals,
  scope,
}: {
  keys: readonly KeyEntry[];
  totals: PortalUsageTotals;
  scope: KeyScope;
}) {
  return (
    <>
      <h3 className="portal-group-title">
        Per key · since each key was created
      </h3>
      <ScrollTable
        regionLabel="Usage per key"
        resetKey="portal-usage"
        caption="Aggregate spending and tokens per key"
        headings={['Key', 'Spent', 'Limit', 'Tokens in', 'Tokens out']}
      >
        {keys.map((item) => (
          <TableRow role="row" key={item.id}>
            <DataCell label="Key">
              <div className="portal-table-identity">
                <strong className="portal-key-name">{item.name}</strong>
              </div>
            </DataCell>
            <DataCell label="Spent">{amount(item.spentAtomic, scope)}</DataCell>
            <DataCell label="Limit">{amount(item.limitAtomic, scope)}</DataCell>
            <DataCell label="Tokens in">{tokens(item.tokensIn)}</DataCell>
            <DataCell label="Tokens out">{tokens(item.tokensOut)}</DataCell>
          </TableRow>
        ))}
        {totals.retiredCount > 0 && (
          <TableRow role="row">
            <DataCell label="Key">
              <div className="portal-table-identity">
                <strong className="portal-key-name">
                  Retired keys · {totals.retiredCount}
                </strong>
              </div>
            </DataCell>
            <DataCell label="Spent">
              {amount(totals.retiredSpentAtomic, scope)}
            </DataCell>
            <DataCell label="Limit">
              <span className="ui-help-text">—</span>
            </DataCell>
            <DataCell label="Tokens in">
              {tokens(totals.retiredTokensIn)}
            </DataCell>
            <DataCell label="Tokens out">
              {tokens(totals.retiredTokensOut)}
            </DataCell>
          </TableRow>
        )}
      </ScrollTable>
      <Notice tone={TONE.INFO} dismissible>
        Live counts and flags are grouped by key, and prompt or response content
        never appears here.
      </Notice>
    </>
  );
}
function UsageHealthy({
  keys,
  totals,
  scope,
  online,
  inFlight,
}: {
  keys: readonly KeyEntry[];
  totals: PortalUsageTotals;
  scope: KeyScope;
  online: boolean;
  inFlight: number | null;
}) {
  const total = BigInt(totals.totalSpentAtomic);
  return (
    <>
      <Facts>
        <Pair
          label="Spending across your keys · all keys, since each key was created"
          value={total === 0n ? 'No history yet' : amount(String(total), scope)}
        />
        <Pair
          label="In flight now · live relay signal"
          value={
            online && inFlight !== null ? String(inFlight) : 'No live signal'
          }
        />
      </Facts>
      <UsageTable keys={keys} totals={totals} scope={scope} />
    </>
  );
}
export function PortalUsage({
  keys: controller,
  remote,
}: {
  keys: PortalKeysController;
  remote: RemoteController;
}) {
  const { state, run } = controller;
  const keys = state.snapshot?.keys ?? [];
  const scope = state.snapshot?.scope;
  const totals = state.snapshot ? portalUsageTotals(state.snapshot) : null;
  if (!scope || !totals)
    return (
      <PagePanel>
        <div className="portal-page">
          <StatePanel
            title="Connect your USDC buyer"
            description="Start the local buyer in Solo mode to review usage."
          />
        </div>
      </PagePanel>
    );
  const online = remote.status?.state === REMOTE_ACCESS_STATE.ONLINE;
  const inFlight = remote.status?.inFlight ?? null;
  const blocked = !!state.snapshot?.blocked;
  return (
    <PagePanel>
      <div className="portal-page">
        <section className="ui-section" aria-labelledby="portal-usage-title">
          <div className="ui-section-title">
            <h2 id="portal-usage-title">Usage</h2>
          </div>
          <p className="ui-help-text">
            Aggregate amounts and token counts only, each labeled with its scope
            and measurement window. No prompt or response content is ever
            visible here.
          </p>
          {state.error && (
            <StatePanel
              title="Usage unavailable"
              description={state.error + ' Refresh before trusting totals.'}
            />
          )}
          {!state.error && blocked && <PortalReviewPanel run={run} totals />}
          {!state.error && !blocked && (
            <UsageHealthy
              keys={keys}
              totals={totals}
              scope={scope}
              online={online}
              inFlight={inFlight}
            />
          )}
        </section>
      </div>
    </PagePanel>
  );
}

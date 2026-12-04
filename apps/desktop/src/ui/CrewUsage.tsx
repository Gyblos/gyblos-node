import { REMOTE_ACCESS_STATE } from '../remote-access-model';
import { usdcApiAmount as amount } from '../usdc-api-model';
import { useRemoteAccess } from './crew-shared';
import { DataCell, TableRow } from './DataTable';
import { Facts, Pair, StatePanel } from './Management';
import { Notice } from './Notice';
import { ScrollTable } from './ScrollTable';
import { TONE } from './status-tone';
import { PagePanel } from './UI';
import { useUsdcApiKeys } from './useUsdcApiKeys';

export function CrewUsage() {
  const { state } = useUsdcApiKeys();
  const remote = useRemoteAccess();
  const keys = state.snapshot?.keys ?? [];
  const scope = state.snapshot?.scope;
  const online = remote.status?.state === REMOTE_ACCESS_STATE.ONLINE;
  const inFlight = remote.status?.inFlight ?? null;
  const total = keys.reduce((sum, item) => sum + BigInt(item.spentAtomic), 0n);
  if (!scope)
    return (
      <PagePanel>
        <div className="crew-page">
          <StatePanel
            title="Connect your USDC buyer"
            description="Start the local buyer in Solo mode to review usage."
          />
        </div>
      </PagePanel>
    );
  return (
    <PagePanel>
      <div className="crew-page">
        <section className="ui-section" aria-labelledby="crew-usage-title">
          <div className="ui-section-title">
            <h2 id="crew-usage-title">Usage</h2>
          </div>
          <p className="ui-help-text">
            Aggregate amounts only, each labeled with its scope and measurement
            window. No prompt, response or person is ever visible here.
          </p>
          <Facts>
            <Pair
              label="Spending across your keys · all keys, since each key was created"
              value={
                total === 0n ? 'No history yet' : amount(String(total), scope)
              }
            />
            <Pair
              label="In flight now · live relay signal"
              value={
                online && inFlight !== null
                  ? String(inFlight)
                  : 'No live signal'
              }
            />
          </Facts>
          <h3 className="crew-group-title">
            Per key · since each key was created
          </h3>
          <ScrollTable
            regionLabel="Usage per key"
            resetKey="crew-usage"
            caption="Aggregate spending per key"
            headings={['Key', 'Spent', 'Limit']}
          >
            {keys.map((item) => (
              <TableRow role="row" key={item.id}>
                <DataCell label="Key">
                  <div className="crew-table-identity">
                    <strong className="crew-key-name">{item.name}</strong>
                  </div>
                </DataCell>
                <DataCell label="Spent">
                  {amount(item.spentAtomic, scope)}
                </DataCell>
                <DataCell label="Limit">
                  {amount(item.limitAtomic, scope)}
                </DataCell>
              </TableRow>
            ))}
          </ScrollTable>
          <Notice tone={TONE.INFO}>
            Live counts and flags are grouped by key, never by person, and
            prompt content never appears here.
          </Notice>
        </section>
      </div>
    </PagePanel>
  );
}

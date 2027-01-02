import type { EconomyData } from './economy-report';
import { Results } from './friction';
import { cash } from './operations';
import { Card } from './ui';
import { RULES } from './validation';

const usd = (value: number) => cash.format(value / RULES.micros);
const units = (value: number) =>
  (value / RULES.micros).toLocaleString('en-US', {
    maximumFractionDigits: RULES.precision,
  }) + ' USDC';
function Reserve({
  occupancy,
  capital,
  days,
}: {
  occupancy: EconomyData['occupancy'];
  capital: EconomyData['capital'];
  days: number;
}) {
  return (
    <div className="pair">
      <Card>
        <h2>Reserved seller capacity</h2>
        <p>
          Time held by managed calls divided by current slots over {days} days.
          Capacity changes and unresolved calls affect this estimate.
        </p>
        <Results
          title="Reserved slots"
          headings={['Seller', 'Slots', 'Calls', 'Reserved']}
          rows={occupancy.map((row) => [
            row.label,
            row.slots,
            row.calls,
            (
              (row.busy * RULES.percent) /
              (row.slots * days * RULES.day)
            ).toLocaleString('en-US', {
              maximumFractionDigits: RULES.precision,
            }) + '%',
          ])}
        />
      </Card>
      <Card>
        <h2>Capital in payment channels</h2>
        {capital ? (
          <>
            <strong>{units(capital.locked)}</strong>
            <p>
              {capital.open} open channels · operator statement at{' '}
              {new Date(capital.asOf).toISOString()}.
            </p>
          </>
        ) : (
          <p>No current channel snapshot.</p>
        )}
        <small>
          Deposits less claims and refunds from a complete statement less than
          one hour old. A request authorization cannot establish the current
          balance.
        </small>
      </Card>
    </div>
  );
}
export function Economy({ data, days }: { data?: EconomyData; days: number }) {
  if (!data) return null;
  const { groups, alternates, occupancy, capital, mismatch } = data;
  return (
    <section id="economics">
      <h2>Authorized margin</h2>
      <p>
        Captured USD credits less the per-call USDC authorization at nominal
        parity over {days} complete days. Each dimension describes the same
        calls. Excludes fees, exchange differences and settlement adjustments.
      </p>
      <Card>
        {mismatch ? (
          <mark>
            Capture and authorization records disagree. Margins withheld.
          </mark>
        ) : (
          <>
            <Results
              title="Matched authorizations"
              headings={[
                'Segment',
                'Accounts',
                'Calls',
                'Captured',
                'Authorized',
                'Margin',
              ]}
              rows={groups.map((row) => [
                row.label,
                row.accounts,
                row.calls,
                usd(row.revenue),
                units(row.approved),
                usd(row.spread),
              ])}
            />
            {alternates && (
              <p>
                Alternate routes · {alternates.calls} calls from{' '}
                {alternates.accounts} consenting accounts.{' '}
                {units(alternates.approved)} authorized against{' '}
                {usd(alternates.revenue)} captured. The price of the unused
                route is unknown.
              </p>
            )}
          </>
        )}
      </Card>
      <Reserve occupancy={occupancy} capital={capital} days={days} />
    </section>
  );
}

import { RULES, type Filter, type Operations } from './report';
import { Routes } from './trends';
import {
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui';

export const cash = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: RULES.precision,
});
function amounts(data: Record<string, number>) {
  return (
    <div className="grid">
      {Object.entries(data).map(([label, value]) => (
        <Card key={label}>
          {label}
          <strong>{cash.format(value / RULES.micros)}</strong>
        </Card>
      ))}
    </div>
  );
}
function Cutoff({ value, now }: { value: number; now: number }) {
  return (
    <p>
      {now - value >= RULES.day && <mark>Stale balance</mark>}Snapshot ·{' '}
      {new Date(value).toISOString()}
    </p>
  );
}
export function Sources({
  network,
  welcome,
  now,
  filter,
}: Operations & { now: number; filter: Filter }) {
  const balance = network?.money;

  return (
    <>
      <section id="credits">
        <h2>Inference credits</h2>
        {network && balance ? (
          <>
            <Cutoff value={network.balanceAsOf ?? network.asOf} now={now} />
            {amounts({
              Credited: balance.credited,
              Consumed: balance.consumed,
              Available: balance.available,
              Held: balance.held,
            })}
            <p>
              {balance.orders} credited orders · {balance.payers} paying
              accounts · lifetime ledger
            </p>
          </>
        ) : (
          <p>Ledger totals unavailable</p>
        )}
        <h2>Welcome grants</h2>
        {welcome ? (
          <>
            <Cutoff value={welcome.asOf} now={now} />
            {amounts({
              Spendable: welcome.spendable,
              Reserved: welcome.reserved,
              Reported: welcome.consumed,
              Expired: welcome.expired,
            })}
          </>
        ) : (
          <p>Grant totals unavailable</p>
        )}
      </section>
      <Traffic network={network} now={now} filter={filter} />
    </>
  );
}
function Traffic({
  network,
  filter,
  now,
}: {
  network: Operations['network'];
  filter: Filter;
  now: number;
}) {
  const rows = network?.routes.filter(
    (row) => filter.provider === 'all' || row.provider === filter.provider,
  );
  const keys = network?.keys;
  return (
    <section id="routes">
      <Card>
        <h2>External API traffic</h2>
        {network && <Cutoff value={network.asOf} now={now} />}
        {keys && (
          <p>
            {keys.active} active keys · {keys.revoked} revoked · {keys.owners}{' '}
            owners in retained key records
          </p>
        )}
        <p>
          Last {filter.days} complete UTC days · accounts may use several
          providers. Sellers count managed routes only.
        </p>
        <Routes filter={filter} />
        {rows?.length ? (
          <Table label="Provider outcomes">
            <TableHeader>
              <TableRow>
                {[
                  'Provider',
                  'Accounts',
                  'Calls',
                  'Success',
                  'Errors',
                  'Interrupted',
                  'Cancelled',
                  'Models',
                  'Sellers',
                ].map((item) => (
                  <TableHead key={item}>{item}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.provider}>
                  <TableCell>
                    {row.provider}
                    {row.funding && (
                      <div>{`Free ${row.funding.free} · Welcome ${row.funding.welcome} · Unknown ${row.funding.unknown}`}</div>
                    )}
                  </TableCell>
                  <TableCell>{row.accounts}</TableCell>
                  <TableCell>{row.requests}</TableCell>
                  <TableCell>{row.successes}</TableCell>
                  <TableCell>{row.errors}</TableCell>
                  <TableCell>{row.interrupted}</TableCell>
                  <TableCell>{row.cancelled}</TableCell>
                  <TableCell>{row.models}</TableCell>
                  <TableCell>{row.sellers || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p>No reportable provider traffic</p>
        )}
      </Card>
    </section>
  );
}

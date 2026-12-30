import { bands, windows, type Data } from './friction-report';
import { Ratio } from './trends';
import {
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui';

type TableValue = string | number;
export function Results({
  title,
  headings,
  rows,
}: {
  title: string;
  headings: string[];
  rows: TableValue[][];
}) {
  if (!rows.length) return <small>{title} · no reportable group</small>;
  return (
    <Table label={title} className="matrix">
      <TableHeader>
        <TableRow>
          {headings.map((name) => (
            <TableHead key={name}>{name}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row[0]}>
            {row.map((value, i) => (
              <TableCell key={headings[i]} data-heading={headings[i]}>
                {typeof value === 'number'
                  ? value.toLocaleString('en-US')
                  : value}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
const ms = (value: number) => value.toLocaleString('en-US') + ' ms';
function Activation({ acquisition: cohort, first, keys }: Data) {
  return (
    <div className="pair">
      <Card>
        <h2>First seven days</h2>
        {cohort ? (
          <>
            <Ratio
              label="Successful API call"
              value={cohort.activated}
              total={cohort.accounts}
            />
            <Ratio
              label="Error before first success"
              value={cohort.errorsBefore}
              total={cohort.accounts}
            />
            <p>
              {cohort.keys} created a key · {cohort.afterKey} succeeded after
              creation · {cohort.returned} active on day one.
            </p>
          </>
        ) : (
          <p>Waiting for a mature signup cohort.</p>
        )}
        {keys && (
          <>
            <Ratio
              label="Owners without a successful new key"
              value={keys.accounts - keys.successfulOwners}
              total={keys.accounts}
            />
            <Ratio
              label="Keys with no successful call"
              value={keys.unsuccessful}
              total={keys.issued}
            />
            <p>
              {keys.attempted} attempted · {keys.unused} unused (no admitted
              requests) · {keys.issued - keys.unused - keys.successful} admitted
              without success · {keys.accounts} owners.
            </p>
          </>
        )}
      </Card>
      <Card>
        <h2>Time to first success or error</h2>
        <p>
          Elapsed since signup, among accounts with each outcome within seven
          days. Error includes authenticated refusals.
        </p>
        <Results
          title="First outcomes"
          headings={['Path', 'Accounts', 'p50', 'p95']}
          rows={first.map((row) => [
            windows[row.kind],
            row.accounts,
            ms(row.p50),
            ms(row.p95),
          ])}
        />
      </Card>
    </div>
  );
}
function Returns({ models, bands: timings, switching }: Data) {
  return (
    <div className="pair">
      <Card>
        <h2>Model return</h2>
        <p>
          Developers who succeeded with the same model on two or more UTC days
          in the selected period.
        </p>
        <Results
          title="Return by model"
          headings={['Model', 'Accounts', 'Returned']}
          rows={models.map((row) => [row.model, row.accounts, row.returned])}
        />
        {switching && (
          <>
            <h3>BYOK to Gyblos</h3>
            <Ratio
              label="Used Gyblos within 30 days"
              value={switching.network}
              total={switching.eligible}
            />
            <p>
              {switching.paid} also spent paid credits. Includes only accounts
              observed since signup with BYOK first.
            </p>
          </>
        )}
      </Card>
      <Card>
        <h2>Latency and return</h2>
        <p>
          First timed stream in the window, grouped by time to first text.
          Return means a successful API call on a later UTC day. This comparison
          cannot establish a cause.
        </p>
        <Results
          title="Return by first text"
          headings={['First text', 'Accounts', 'Returned', 'No return']}
          rows={timings.map((row) => [
            bands[row.band],
            row.accounts,
            row.returned,
            row.accounts - row.returned,
          ])}
        />
      </Card>
    </div>
  );
}
function Share({ mix }: { mix: Data['mix'] }) {
  if (!mix) return null;
  return (
    <Card>
      <h2>Gyblos share of external API activity</h2>
      <p>
        {mix.accounts} consenting developers with successful calls. Gyblos
        includes dedicated and managed buyers.
      </p>
      <div className="pair">
        <Ratio label="Gyblos requests" value={mix.gyblos} total={mix.calls} />
        {mix.tokens && mix.networkTokens !== null ? (
          <Ratio
            label="Gyblos tokens with usage reported"
            value={mix.networkTokens}
            total={mix.tokens}
          />
        ) : (
          <small>Token share unavailable</small>
        )}
      </div>
      <small>
        Input and output usage available for {mix.known} of {mix.calls} calls.
      </small>
      {mix.shared !== null && (
        <p>
          {mix.byok} used only BYOK · {mix.shared} used both · {mix.network}{' '}
          used only Gyblos.
        </p>
      )}
    </Card>
  );
}
export function Friction({ data }: { data?: Data | null }) {
  if (!data) return null;
  return (
    <section id="friction">
      <h2>Activation and friction</h2>
      <p>
        Signups and newly issued keys from the selected number of days ending
        one week before the cutoff. Each has seven days of follow-up.
      </p>
      <Activation {...data} />
      <h3>Repeat usage</h3>
      <Share mix={data.mix} />
      <Returns {...data} />
      <h3>Unserved API demand</h3>
      <div className="pair">
        {(
          [
            ['Models unavailable', data.demand],
            ['No seller capacity', data.capacity],
          ] as const
        ).map(([title, items]) => (
          <Card key={title}>
            <h2>{title}</h2>
            <Results
              title={title}
              headings={['Model', 'Accounts', 'Attempts']}
              rows={items.map((item) => [
                item.model,
                item.accounts,
                item.attempts,
              ])}
            />
          </Card>
        ))}
      </div>
    </section>
  );
}

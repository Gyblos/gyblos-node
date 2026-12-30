import {
  labels,
  providers,
  RULES,
  stages,
  type Filter,
  type Operations,
  type Report,
} from './report';
import {
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui';

export const trendStyles = `
header svg{width:23px;height:23px}.tools,.core,.ratio{display:flex;gap:14px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.tools{margin:32px 0 12px}.tools h1{margin:0;font-size:clamp(26px,3.1vw,38px)}.tools p{margin:4px 0}
.options{display:flex;flex-wrap:wrap;gap:4px;background:#e9efee;border-radius:9px;padding:4px;width:fit-content}
.options a{padding:5px 10px;text-decoration:none;border-radius:6px;font-weight:560;font-size:14px;color:#3d5151}
.options a:hover{text-decoration:underline}.options [aria-current=true]{background:#fff;box-shadow:0 1px 3px #19262a24;color:#07594c}
.core{display:grid;grid-template-columns:minmax(220px,1fr) minmax(0,2fr);gap:26px}
.core strong{font-size:clamp(42px,5.4vw,68px);font-weight:600;line-height:1.15;color:#066658}
.core h2{font-size:16px}.core p{margin:8px 0}
.series{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:clamp(2px,.7vw,9px);margin:12px 0 0}
.series div{text-align:center;font-size:13px;align-content:end}
.track{height:115px;display:flex;align-items:end;border-bottom:1px solid #cad8d5;background:repeating-linear-gradient(to top,transparent,transparent calc(50% - 1px),#e2e9e8 calc(50% - 1px),#e2e9e8 50%)}
.track i{display:block;background:#087562;width:100%;border-radius:4px 4px 0 0}
.series small{font-size:12px;padding-top:6px}.band{display:flex;flex-wrap:wrap;gap:10px 24px;padding-top:15px;border-top:1px solid #e0e7e6;margin-top:18px;font-size:14px}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:16px}
.ratio{font-size:15px;margin:9px 0}.ratio b{font-size:18px}
.meter{display:block;height:6px;background:#e9efee;border-radius:4px;overflow:hidden;margin-bottom:8px}
.meter i{display:block;background:#087562;height:100%}
details{margin-top:20px}summary{cursor:pointer;font-weight:620;color:#066658}summary:hover{text-decoration:underline}
#routes .options{margin:16px 0}
@media(max-width:600px){
 #events .steps tr{display:grid;grid-template-columns:repeat(4,1fr)}
 #events .steps td,#events .steps th{padding:7px 1px;text-align:left;font-size:13px;overflow-wrap:anywhere}
 #events .steps tr>:first-child{grid-column:1/-1;border:0;padding:11px 0 0;font-weight:630}
 #events .steps thead tr>:first-child{position:absolute;clip-path:inset(100%)}
}
@media(max-width:720px){.core{grid-template-columns:1fr;gap:16px}.series small{font-size:10px}.series div{font-size:11px}.series.long b{display:none}.series.long div:nth-child(even) small{visibility:hidden}.band{font-size:13px}.pair{gap:10px} .tools{margin-top:24px}}
`;
const number = (value?: number | null) => value?.toLocaleString('en-US') ?? '—';
const link = ({ days, provider }: Filter) =>
  '/?days=' + days + '&provider=' + provider;
export function Range({ filter }: { filter: Filter }) {
  return (
    <div className="options" role="group" aria-label="Comparison window">
      {[RULES.week, RULES.week * 2].map((days) => (
        <a
          key={days}
          href={link({ ...filter, days })}
          aria-current={filter.days === days}
        >
          {days} days
        </a>
      ))}
    </div>
  );
}
export function Routes({ filter }: { filter: Filter }) {
  return (
    <div className="options" role="group" aria-label="Provider for API traffic">
      {providers.map((provider) => (
        <a
          key={provider}
          href={link({ ...filter, provider }) + '#routes'}
          aria-current={filter.provider === provider}
        >
          {provider === 'all' ? 'All providers' : provider}
        </a>
      ))}
    </div>
  );
}
function comparison(current?: number | null, previous?: number | null) {
  if (current == null || !previous) return '—';
  const percent = (current / previous - 1) * RULES.percent;
  return (percent > 0 ? '+' : '') + percent.toFixed(1) + '%';
}
function Daily({ period, through }: Report) {
  if (!period?.series.length)
    return (
      <p>
        Daily API developers will appear after ten accounts complete requests on
        the same day.
      </p>
    );
  const peak = Math.max(...period.series.map((row) => row.accounts));
  return (
    <div>
      <h2>Daily API developers</h2>
      <small>
        Successful calls by UTC day · gaps indicate missing or withheld data
      </small>
      <div className={period.days === RULES.week ? 'series' : 'series long'}>
        {Array.from({ length: period.days }, (_, i) => {
          const day = through - (period.days - i) * RULES.day;
          const accounts = period.series.find(
            (point) => point.day === day,
          )?.accounts;
          const date = new Date(day).toISOString().split('T')[0] ?? '';
          const label =
            date +
            ' · ' +
            (accounts ? number(accounts) + ' accounts' : 'Unavailable');
          return (
            <div key={day} title={label} role="img" aria-label={label}>
              <b>{number(accounts)}</b>
              <span className="track">
                {accounts && (
                  <i
                    style={{ height: (accounts / peak) * RULES.percent + '%' }}
                  />
                )}
              </span>
              <small>
                {date
                  .split('-')
                  .slice(period.days === RULES.week ? 1 : 2)
                  .join('-')}
              </small>
            </div>
          );
        })}
      </div>
    </div>
  );
}
export function Recurrence(report: Report) {
  const { active, period } = report;
  return (
    <section id="usage">
      <Card>
        <div className="core">
          <div>
            <h2>Returning API developers</h2>
            <strong>{number(active?.core)}</strong>
            <p>
              Successful calls on at least two of the last seven complete UTC
              days.
            </p>
            <small>
              Previous week · {number(period?.previousCore)} ·{' '}
              {comparison(active?.core, period?.previousCore)}
            </small>
          </div>
          <Daily {...report} />
        </div>
        <div className="band">
          <span>
            Active yesterday <b>{number(active?.daily)}</b>
          </span>
          <span>
            7 days <b>{number(active?.weekly)}</b>
          </span>
          <span>
            30 days <b>{number(active?.monthly)}</b>
          </span>
        </div>
      </Card>
    </section>
  );
}
export function Ratio({
  label,
  value,
  total,
}: {
  label: string;
  value: number;
  total: number;
}) {
  const percentage = (value / total) * RULES.percent;
  return (
    <div>
      <div className="ratio">
        <span>{label}</span>
        <b>{percentage.toFixed(1)}%</b>
      </div>
      <span aria-hidden="true" className="meter">
        <i style={{ width: percentage + '%' }} />
      </span>
      <small>
        {number(value)} of {number(total)}
      </small>
    </div>
  );
}
export function Acquisition({
  report,
  network,
}: {
  report: Report;
  network: Operations['network'];
}) {
  const visits = report.period?.visits;
  const logins = network?.logins;
  return (
    <section id="acquisition">
      <h2>Sign-in journey</h2>
      <p>
        Last {report.period?.days ?? RULES.week} complete UTC days. A visit can
        include multiple sign-in attempts.
      </p>
      <div className="pair">
        <Card>
          {visits ? (
            <>
              <Ratio
                label="Visits with a login click"
                value={visits.clicked}
                total={visits.visits}
              />
              <p>
                {number(report.loginClicks)} clicks · {number(visits.linked)}{' '}
                clicked visits linked to an account.
              </p>
            </>
          ) : (
            <p>
              Visit attribution needs ten linked accounts with a login click.
            </p>
          )}
        </Card>
        <Card>
          {logins ? (
            <>
              <Ratio
                label="Verified GitHub completions"
                value={logins.completed}
                total={logins.attempts}
              />
              <p>
                {number(logins.accounts)} accounts · {number(logins.registered)}{' '}
                new · {number(logins.attempts - logins.completed)} unmatched
                attempts.
              </p>
            </>
          ) : (
            <p>Verified sign-in totals unavailable.</p>
          )}
        </Card>
      </div>
    </section>
  );
}
export function Interactions({ period }: Report) {
  if (!period?.actions.length) return null;
  return (
    <details>
      <summary>Console actions by linked account</summary>
      <Table label="Opted-in console activity">
        <TableHeader>
          <TableRow>
            <TableHead>Action</TableHead>
            <TableHead>Actions</TableHead>
            <TableHead>Accounts</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {period.actions.map((row) => (
            <TableRow key={row.action}>
              <TableCell>{labels[row.action]}</TableCell>
              <TableCell>{number(row.attempts)}</TableCell>
              <TableCell>{number(row.accounts)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </details>
  );
}
export function Activity(report: Report) {
  const { events, period } = report;
  return (
    <section id="events">
      <Card>
        <h2>Product activity</h2>
        <p>
          Accounts by completed step across {period?.days ?? RULES.week}{' '}
          complete UTC days. Accounts can appear in several rows. Changes
          compare distinct people.
        </p>
        <Table className="steps" label="Product activity">
          <TableHeader>
            <TableRow>
              {[
                'Event',
                'Actions',
                'Accounts',
                'Previous period',
                'Change',
              ].map((label) => (
                <TableHead key={label}>{label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(stages).map(([stage, label]) => {
              const current = events.find((item) => item.stage === stage);
              const prior = period?.previous.find(
                (item) => item.stage === stage,
              );
              return (
                <TableRow key={stage}>
                  <TableCell>{label}</TableCell>
                  <TableCell>{number(current?.attempts)}</TableCell>
                  <TableCell>{number(current?.people)}</TableCell>
                  <TableCell>{number(prior?.people)}</TableCell>
                  <TableCell>
                    {comparison(current?.people, prior?.people)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <Interactions {...report} />
      </Card>
    </section>
  );
}

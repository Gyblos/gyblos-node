import { Activity01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Alerts } from './alerts';
import { ClientTiming } from './client';
import { Economy } from './economy';
import { Friction } from './friction';
import { DataHealth } from './health';
import { Attention, Outcomes } from './issues';
import { Landing } from './landing';
import { Onboarding } from './onboarding';
import { Sources } from './operations';
import {
  metrics,
  RULES,
  type Filter,
  type Operations,
  type Report,
} from './report';
import {
  Acquisition,
  Activity,
  Range,
  Recurrence,
  trendStyles,
} from './trends';
import {
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui';
import { Welcome } from './welcome';

const styles = `
*{box-sizing:border-box}body{margin:0;background:#f5f7f8;color:#19262a;font:15px/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:1220px;padding:28px clamp(16px,4vw,48px) 64px}header,nav{display:flex;flex-wrap:wrap;align-items:center;gap:12px}header{font-weight:680}header small{margin-left:auto}nav{gap:22px;border-block:1px solid #d8e1e1;padding:12px 0}
a{color:#066658;text-underline-offset:4px}h1{letter-spacing:-.04em;font-size:clamp(30px,4vw,44px);line-height:1.1;margin:44px 0 8px}h2{font-size:20px;margin:0 0 6px}small,p{color:#52656b}p{margin:4px 0 20px}section{margin:32px 0;scroll-margin:18px}
.steps-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(236px,100%),1fr));gap:20px 28px;margin-bottom:20px}.notices{display:grid;gap:8px;overflow-wrap:anywhere;margin:12px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:12px}
[data-slot=card]{background:white;border:1px solid #dae2e2;border-radius:14px;padding:20px;min-width:0}
strong{display:block;overflow-wrap:anywhere;font-size:24px;letter-spacing:-.03em}small{display:block;font-size:13px}
[data-slot=table-container]{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}td,th{text-align:right;padding:13px;border-bottom:1px solid #e4ebeb}td:first-child,th:first-child{text-align:left;padding-left:0}thead{color:#52656b;font-size:13px}tbody tr:hover{background:#f5faf9}mark{display:block;background:#fff0cc;color:#804700;padding:12px;border-radius:8px}footer{font-size:14px;color:#52656b}svg{color:#087562}:focus-visible{outline:3px solid #136fcf;outline-offset:2px}
#health [data-state]{display:flex;gap:8px;align-items:center;margin-top:4px;font-size:21px}
#health [data-state] svg{color:inherit;flex-shrink:0}
#health [data-state=good]{color:#087562}
#health [data-state=unknown]{color:#52656b}
#health [data-state=warning]{color:#ad3434}
#health [data-state=waiting]{color:#885203}
#health>.pair{margin-top:15px}
#health dl{margin:12px 0 18px}
#health dl div{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline;justify-content:space-between;padding:8px 0;border-top:1px solid #e4ebeb}
#health dt{color:#52656b;font-size:14px}
#health dd{font-weight:620;margin:0;overflow-wrap:anywhere}
#health [data-slot=card]{display:flex;flex-direction:column}
#health [data-slot=card]>small:last-child{margin-top:auto}
#economics>.pair,#friction>[data-slot=card]+.pair,#landing>.pair+[data-slot=card],#client>.pair+[data-slot=card]{margin-top:16px}
[data-slot=table-container]{container-type:inline-size}
.matrix{white-space:normal;overflow-wrap:anywhere}
@container (max-width:820px){
 .matrix{display:block}.matrix thead{position:absolute;clip-path:inset(100%);width:1px;overflow:hidden}
 .matrix tbody{display:block}
 .matrix tbody tr{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(90px,100%),1fr));padding:13px 0;border-top:1px solid #e4ebeb}
 .matrix td{border:none;text-align:left;padding:0;overflow-wrap:anywhere;font-size:14px}
 .matrix td:first-child{grid-column:1/-1;font-size:15px;font-weight:620}
 .matrix td:not(:first-child)::before{content:attr(data-heading);display:block;color:#52656b;font-size:12px}
}
@media(max-width:600px){
 nav{gap:10px 15px;font-size:14px}
 [data-slot=card]{padding:15px}
 #usage .grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 #events table{white-space:normal;font-size:14px}
 #events td,#events th{padding:12px 5px}
 #events td:first-child,#events th:first-child{padding-left:0}
 #events td:last-child,#events th:last-child{padding-right:0}
}
`;
const date = (time: number) => new Date(time).toISOString().split('T')[0];
const number = (value: number | null | undefined) =>
  value?.toLocaleString('en-US') ?? '—';
const headings = [
  'Activated · 7d',
  'Paid · 30d',
  'Repeat · 30d',
  'D1',
  'D7',
  'D30',
];
function Cohorts({ cohorts, through }: Report) {
  return (
    <section id="cohorts">
      <Card>
        <h2>Activation and retention</h2>
        <p>
          Signup cohorts · last 90 days. Rates show successes over eligible
          accounts. Repeat purchase starts at the first credit.
        </p>
        {cohorts.length === 0 ? (
          <p>No reportable cohorts.</p>
        ) : (
          <Table label="Cohort performance">
            <TableHeader>
              <TableRow>
                <TableHead>Signup day</TableHead>
                <TableHead>Accounts</TableHead>
                {headings.map((title) => (
                  <TableHead key={title}>{title}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {cohorts.map((row) => (
                <TableRow key={row.signup_day}>
                  <TableCell>
                    {date(row.signup_day)}
                    {row.through < through && (
                      <mark>Stale · {date(row.through)}</mark>
                    )}
                  </TableCell>
                  <TableCell>{number(row.signups)}</TableCell>
                  {metrics(row).map(([n, d], i) => (
                    <TableCell key={headings[i]}>
                      {n === null || d === null ? (
                        '—'
                      ) : (
                        <>
                          {((n / d) * RULES.percent).toFixed(1)}%
                          <small>
                            {n} / {d}
                          </small>
                        </>
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </section>
  );
}
function Warnings({
  network,
  now,
  through,
}: {
  network: Operations['network'];
  now: number;
  through: number;
}) {
  return (
    <>
      {' '}
      {network?.queue?.lagging && (
        <mark>
          Gateway events have been waiting over an hour. Recent results may be
          incomplete.
        </mark>
      )}
      {network?.queue?.erasing && (
        <mark>Analytics deletion requests have been waiting over an hour.</mark>
      )}
      {now - through >= RULES.day && (
        <mark>Stale report. Check the source before making decisions.</mark>
      )}
    </>
  );
}
function Navigation({
  report,
  sources,
}: {
  report: Report;
  sources: Operations;
}) {
  return (
    <nav>
      <a href="#usage">Usage</a>
      <a href="#alerts">Alerts</a>
      <a href="#health">Data Health</a>
      {!!report.period?.landing?.length && <a href="#landing">Landing</a>}
      <a href="#acquisition">Sign-in</a>
      {report.period?.path && <a href="#onboarding">Onboarding</a>}
      <a href="#events">Product activity</a>
      {sources.network?.friction && <a href="#friction">Friction</a>}
      {report.period?.client && <a href="#client">Client timing</a>}
      <a href="#cohorts">Cohorts</a>
      <a href="#credits">Credits</a>
      {sources.network?.economics && <a href="#economics">Economics</a>}
      <a href="#routes">Providers</a>
    </nav>
  );
}
export function page(
  report: Report,
  now: number,
  sources: Operations,
  filter: Filter = { days: RULES.week, provider: 'all' },
) {
  return (
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>Gyblos · Analytics</title>
          <style>{styles + trendStyles}</style>
        </head>
        <body>
          <main>
            <header>
              <HugeiconsIcon icon={Activity01Icon} />
              Gyblos Analytics<small>Operator · Read only</small>
            </header>
            <div className="tools">
              <div>
                <h1>Developer activity</h1>
                <p>Complete days before {date(report.through)} 00:00 UTC</p>
              </div>
              <Range filter={filter} />
            </div>
            <Warnings
              network={sources.network}
              now={now}
              through={report.through}
            />
            <Navigation report={report} sources={sources} />
            <Recurrence {...report} />
            <Alerts
              network={sources.network}
              now={now}
              through={report.through}
            />
            <DataHealth report={report} network={sources.network} now={now} />
            <Landing period={report.period} />
            <Acquisition report={report} network={sources.network} />
            <Outcomes network={sources.network} />
            <Onboarding period={report.period} />
            <Activity {...report} />
            <Friction data={sources.network?.friction} />
            <ClientTiming period={report.period} />
            <Cohorts {...report} />
            <Attention network={sources.network} />
            <Sources {...sources} now={now} filter={filter} />
            <Welcome data={sources.network?.welcome} />
            <Economy data={sources.network?.economics} days={filter.days} />
            <footer>
              — Missing, immature or below the reporting minimum of{' '}
              {RULES.minimum}. The cutoff does not guarantee complete
              collection. Credited orders count purchases, not revenue.
            </footer>
          </main>
        </body>
      </html>,
    )
  );
}

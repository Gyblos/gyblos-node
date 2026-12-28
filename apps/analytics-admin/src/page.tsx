import { Activity01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Sources } from './operations';
import { metrics, RULES, stages, type Operations, type Report } from './report';
import {
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './ui';

const styles = `
*{box-sizing:border-box}body{margin:0;background:#f5f7f8;color:#19262a;font:15px/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:1220px;padding:28px clamp(16px,4vw,48px) 64px}header,nav{display:flex;flex-wrap:wrap;align-items:center;gap:12px}header{font-weight:680}header small{margin-left:auto}nav{gap:22px;border-block:1px solid #d8e1e1;padding:12px 0}
a{color:#066658;text-underline-offset:4px}h1{letter-spacing:-.04em;font-size:clamp(30px,4vw,44px);line-height:1.1;margin:44px 0 8px}h2{font-size:20px;margin:0 0 6px}small,p{color:#52656b}p{margin:4px 0 20px}section{margin:32px 0;scroll-margin:18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr));gap:12px}
[data-slot=card]{background:white;border:1px solid #dae2e2;border-radius:14px;padding:20px;min-width:0}
strong{display:block;overflow-wrap:anywhere;font-size:24px;letter-spacing:-.03em}small{display:block;font-size:13px}
[data-slot=table-container]{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}td,th{text-align:right;padding:13px;border-bottom:1px solid #e4ebeb}td:first-child,th:first-child{text-align:left;padding-left:0}thead{color:#52656b;font-size:13px}tbody tr:hover{background:#f5faf9}mark{display:block;background:#fff0cc;color:#804700;padding:12px;border-radius:8px}footer{font-size:14px;color:#52656b}svg{color:#087562}:focus-visible{outline:3px solid #136fcf;outline-offset:2px}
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
function Accounts({ active }: Report) {
  const cards = [
    ['Daily', active?.daily],
    ['7 days', active?.weekly],
    ['30 days', active?.monthly],
    ['2+ of last 7 days', active?.core],
  ] as const;
  return (
    <section id="usage">
      <h2>Active developers</h2>
      <p>
        Distinct accounts with successful external API calls. Rolling windows
        use complete UTC days.
      </p>
      <div className="grid">
        {cards.map(([label, count]) => (
          <Card key={label}>
            {label}
            <strong>{number(count)}</strong>
          </Card>
        ))}
      </div>
    </section>
  );
}
function Funnel({ events, loginClicks }: Report) {
  return (
    <section id="events">
      <Card>
        <h2>Product activity</h2>
        <p>
          Last 7 complete days · actions may overlap. Clicks are consented
          events without account attribution.
        </p>
        <Table label="Product activity">
          <TableHeader>
            <TableRow>
              <TableHead>Event</TableHead>
              <TableHead>Actions</TableHead>
              <TableHead>Accounts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Login clicks</TableCell>
              <TableCell>{number(loginClicks)}</TableCell>
              <TableCell>—</TableCell>
            </TableRow>
            {Object.entries(stages).map(([stage, label]) => {
              const row = events.find((item) => item.stage === stage);
              return (
                <TableRow key={stage}>
                  <TableCell>{label}</TableCell>
                  <TableCell>{number(row?.attempts)}</TableCell>
                  <TableCell>{number(row?.people)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
    </section>
  );
}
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
export function page(report: Report, now: number, sources: Operations) {
  return (
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width,initial-scale=1" />
          <title>Gyblos · Analytics</title>
          <style>{styles}</style>
        </head>
        <body>
          <main>
            <header>
              <HugeiconsIcon icon={Activity01Icon} />
              Gyblos Analytics<small>Operator · Read only</small>
            </header>
            <h1>Developer activity</h1>
            <p>
              Product analytics D1 · before {date(report.through)} 00:00 UTC
            </p>
            {now - report.through >= RULES.day && (
              <mark>
                Stale report. Check the source before making decisions.
              </mark>
            )}
            <nav>
              <a href="#usage">Usage</a>
              <a href="#events">Product activity</a>
              <a href="#cohorts">Cohorts</a>
              <a href="#credits">Credits</a>
              <a href="#routes">Providers</a>
            </nav>
            <Accounts {...report} />
            <Funnel {...report} />
            <Cohorts {...report} />
            <Sources {...sources} now={now} />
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

import { Results } from './friction';
import { labels } from './issue-report';
import { cash } from './operations';
import { RULES, type Operations } from './report';
import { Card } from './ui';

type Network = Pick<Operations, 'network'>;
export function Outcomes({ network }: Network) {
  const exits = network?.logins?.exits;
  const activity = network?.activities;
  if (!exits && !activity) return null;
  return (
    <section id="outcomes">
      <h2>Sign-in and setup outcomes</h2>
      <p>
        Last {network?.days ?? RULES.week} complete UTC days. Each attempt has
        one outcome. A completed login takes precedence over an earlier error.
      </p>
      <div className="pair">
        {exits && (
          <Card>
            <h3>Unfinished sign-ins</h3>
            <Results
              title="Sign-in outcomes"
              headings={['Outcome', 'Attempts']}
              rows={[
                ['No terminal response', exits.abandoned],
                ['Still within login window', exits.pending],
                ['Declined callback', exits.declined],
                ['Device cancelled', exits.cancelled],
                ['Device expired', exits.expired],
                ['Device denied', exits.denied],
                ['Technical failure', exits.failed],
              ]}
            />
            <small>
              Declines reflect a callback hint. Missing terminal responses
              include lost callbacks and expired attempts.
            </small>
          </Card>
        )}
        {activity && (
          <Card>
            <h3>Provider keys and welcome credit</h3>
            <Results
              title="Consented setup outcomes"
              headings={['Result', 'Accounts', 'Actions']}
              rows={activity.map((row) => [
                labels[row.kind],
                row.accounts,
                row.total,
              ])}
            />
            <small>
              Saving a provider key does not verify inference. Repeated claims
              may return an existing grant. See grant totals for issued credit.
            </small>
          </Card>
        )}
      </div>
    </section>
  );
}
const minute = 60_000;
const hour = 3_600_000;
function age(ms: number) {
  if (ms < hour)
    return ms < minute ? 'Under 1 min' : Math.floor(ms / minute) + ' min';
  return Math.floor(ms / hour) + ' h';
}
export function Attention({ network }: Network) {
  const data = network?.attention;
  if (!data || !network) return null;
  const { holds, due, reviews, reasons } = data;
  if (!holds && !reviews && !reasons.length) return null;
  return (
    <section id="attention">
      <h2>Reservations and reviews</h2>
      <p>
        Open items at {new Date(network.asOf).toISOString()}. Due reservations
        are part of the open total. Reserved amounts are maximums.
      </p>
      <div className="pair">
        {holds && (
          <Card>
            <h3>Open reservations</h3>
            <Results
              title="Pending managed calls"
              headings={['Scope', 'Accounts', 'Calls', 'Reserved', 'Oldest']}
              rows={[
                [
                  'Open',
                  holds.accounts,
                  holds.calls,
                  cash.format(holds.amount / RULES.micros),
                  age(holds.oldest),
                ],
                ...(due
                  ? [
                      [
                        'Due for review',
                        due.accounts,
                        due.calls,
                        cash.format(due.amount / RULES.micros),
                        age(due.oldest),
                      ],
                    ]
                  : []),
              ]}
            />
            {!due && (
              <small>Review subset unavailable or below threshold.</small>
            )}
          </Card>
        )}
        {(reviews || reasons.length > 0) && (
          <Card>
            <h3>Card orders under review</h3>
            {reviews && (
              <p>
                {reviews.orders} matched orders · {reviews.accounts} accounts ·{' '}
                {cash.format(reviews.associated / RULES.micros)} in original
                credits · oldest flag {age(reviews.oldest)}
              </p>
            )}
            <Results
              title="Confirmed card review events"
              headings={['Reason', 'Accounts', 'Orders']}
              rows={reasons.map((row) => [
                row.reason === 'dispute'
                  ? 'Dispute reported'
                  : 'Refund reported',
                row.accounts,
                row.orders,
              ])}
            />
            <small>
              Original credits measure exposure. Refund amounts and losses are
              unknown. Reasons cover opted-in orders observed in the last{' '}
              {network.days ?? RULES.week} complete UTC days and can overlap.
            </small>
          </Card>
        )}
      </div>
    </section>
  );
}

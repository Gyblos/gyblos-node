import { Results } from './friction';
import type { Report } from './report';
import { Ratio } from './trends';
import { Card } from './ui';

export function ClientTiming({ period }: Pick<Report, 'period'>) {
  const data = period?.client;
  if (!data || !period) return null;
  const { text } = data;
  return (
    <section id="client">
      <h2>Playground client timing</h2>
      <p>
        Last {period.days} complete UTC days · {data.samples} browser reports
        from {data.accounts} linked accounts. The clock starts before the
        request and stops when the app accepts the first nonempty text.
      </p>
      <div className="pair">
        {data.streamed !== null && data.observed !== null && (
          <Card>
            <Ratio
              label="Streams that delivered text"
              value={data.observed}
              total={data.streamed}
            />
            <small>
              {data.streamed} streaming · {data.samples - data.streamed}{' '}
              buffered
            </small>
          </Card>
        )}
        <Card>
          <Ratio
            label="Responses completed with text"
            value={data.completed}
            total={data.samples}
          />
          <small>
            {data.interrupted} interrupted · {data.cancelled} cancelled ·{' '}
            {data.failed} failed · {data.empty} empty
          </small>
        </Card>
      </div>
      <Card>
        {text ? (
          <Results
            title="First text on completed streams"
            headings={[
              'Timing',
              'Completed streams',
              'Accounts',
              'p50',
              'p90',
              'p95',
              'p99',
            ]}
            rows={[
              [
                'First text',
                text.samples,
                text.accounts,
                text.p50 + ' ms',
                text.p90 + ' ms',
                text.p95 + ' ms',
                text.p99 + ' ms',
              ],
            ]}
          />
        ) : (
          <small>Waiting for enough accounts with completed streams.</small>
        )}
        <p>
          Only completed streams with text contribute to timing. Browser reports
          are voluntary and separate from provider metrics and billing.
        </p>
      </Card>
    </section>
  );
}

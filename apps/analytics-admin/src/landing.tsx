import { Results } from './friction';
import { audience, dimensions } from './landing-report';
import type { Report } from './report';
import { Ratio } from './trends';
import { Card } from './ui';

export function Landing({ period }: Pick<Report, 'period'>) {
  const rows = period?.landing;
  const total = rows?.find((row) => row.dimension === 'all');
  if (!total || !rows || !period) return null;
  return (
    <section id="landing">
      <h2>Landing to console</h2>
      <p>
        Last {period.days} complete UTC days. Visible invitations, first clicks
        and arrivals count page views. Accounts use the first linked arrival
        retained for each person.
      </p>
      <div className="pair">
        <Card>
          <Ratio
            label="Invitation clicked"
            value={total.clicked}
            total={total.views}
          />
        </Card>
        <Card>
          <Ratio
            label="Console arrival with consent"
            value={total.arrived}
            total={total.clicked}
          />
        </Card>
      </div>
      <Card>
        <Results
          title="First linked acquisition"
          headings={[
            'Source or group',
            'Views',
            'Clicks',
            'Arrivals',
            'Linked',
            'Sign-ins',
            'New',
            'Keys',
            'API',
          ]}
          rows={rows.map((row) => [
            dimensions[row.dimension] + ' · ' + audience[row.label],
            row.views,
            row.clicked,
            row.arrived,
            row.accounts,
            row.signed ?? '—',
            row.registered ?? '—',
            row.keys ?? '—',
            row.activated ?? '—',
          ])}
        />
        <p>
          Keys and first external success follow a new signup before the cutoff.
          Recent visits have less time to convert. Dashes hide small groups.
          Compare rows within a dimension.
        </p>
      </Card>
    </section>
  );
}

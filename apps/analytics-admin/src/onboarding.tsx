import type { Report } from './report';
import { Ratio } from './trends';
import { Card } from './ui';

export function Onboarding({ period }: Pick<Report, 'period'>) {
  const data = period?.path;
  if (!data) return null;
  const steps = [
    ['Clicked login', data.clicked, data.visits],
    ['Visits with verified sign-in', data.verified, data.clicked],
    ['New accounts', data.registered, data.signed],
    ['Created a key', data.keys, data.registered],
    ['First API success', data.external, data.keys],
    ['Returned on day one', data.returned, data.external],
    ['First credited top-up', data.paid, data.returned],
    ['Second credited top-up', data.repeated, data.paid],
  ] as const;
  return (
    <section id="onboarding">
      <Card>
        <h2>Ordered onboarding</h2>
        <p>
          First observed visits over {period.days} days ending one week before
          the cutoff. Each step requires the previous step within seven days of
          that visit. Counts switch from visits to unique accounts at sign-in.
        </p>
        <div className="steps-grid">
          {steps.map(([label, value, total]) =>
            value !== null && total !== null ? (
              <Ratio key={label} label={label} value={value} total={total} />
            ) : (
              <small key={label}>{label} · —</small>
            ),
          )}
        </div>
        <small>
          Return requires an API success on the signup day and the next UTC day.
          Purchases before return remain visible in product activity and
          cohorts.
        </small>
      </Card>
    </section>
  );
}

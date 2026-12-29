import { cash } from './operations';
import type { Operations } from './report';
import { Ratio } from './trends';
import { Card } from './ui';
import { RULES } from './validation';

export function Welcome({
  data,
}: {
  data: NonNullable<Operations['network']>['welcome'];
}) {
  if (!data) return null;
  const { subsidy, exhaustion } = data;
  return (
    <div className="pair">
      <Card>
        <h2>After welcome credit runs out</h2>
        {exhaustion ? (
          <>
            <Ratio
              label="First top-up within 30 days"
              value={exhaustion.converted}
              total={exhaustion.eligible}
            />
            <p>
              {exhaustion.prior} purchased before exhaustion. All included
              grants have 30 days of follow-up and no outstanding reservations.
            </p>
            {exhaustion.p50 !== null && exhaustion.p95 !== null && (
              <small>
                Delay to first credit · median{' '}
                {(exhaustion.p50 / RULES.day).toFixed(2)} d · p95{' '}
                {(exhaustion.p95 / RULES.day).toFixed(2)} d
              </small>
            )}
          </>
        ) : (
          <p>Waiting for enough fully spent grants with complete follow-up.</p>
        )}
      </Card>
      <Card>
        <h2>Welcome subsidy per activated account</h2>
        {subsidy ? (
          <>
            <strong>
              {cash.format(
                subsidy.reported / (subsidy.activated * RULES.micros),
              )}
            </strong>
            <p>
              Reported grant usage across {subsidy.accounts} linked accounts
              divided by {subsidy.activated} developers with API success within
              seven days of signup.
            </p>
          </>
        ) : (
          <p>Waiting for enough activated accounts.</p>
        )}
        <small>
          Optional matching for consenting signups in the last 90 complete days.
          Excludes other acquisition costs.
        </small>
      </Card>
    </div>
  );
}

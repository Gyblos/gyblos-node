import { cash } from './operations';
import type { Operations } from './report';
import { Card } from './ui';
import { RULES } from './validation';
import type { Comparison } from './weekly';

const threshold = {
  drop: 15,
  pressure: 10,
  multiple: 3,
  mondayOffset: 3,
} as const;
const rate = (hits: number, total: number) =>
  ((hits * RULES.percent) / total).toFixed(1) +
  '% (' +
  hits +
  '/' +
  total +
  ')';
function signals({ latest, previous, margin }: Comparison) {
  const alerts: string[] = [];
  const priorActivation = previous.activation;
  const currentActivation = latest.activation;
  if (
    priorActivation &&
    currentActivation &&
    priorActivation.activated &&
    currentActivation.activated * priorActivation.accounts * RULES.percent <=
      priorActivation.activated *
        currentActivation.accounts *
        (RULES.percent - threshold.drop)
  )
    alerts.push(
      'Activation fell by at least 15% · ' +
        rate(priorActivation.activated, priorActivation.accounts) +
        ' → ' +
        rate(currentActivation.activated, currentActivation.accounts),
    );
  const priorCards = previous.cards;
  const currentCards = latest.cards;
  if (
    priorCards &&
    currentCards &&
    currentCards.failed * priorCards.attempts >
      priorCards.failed * currentCards.attempts
  )
    alerts.push(
      'Failed checkout rate rose · ' +
        rate(priorCards.failed, priorCards.attempts) +
        ' → ' +
        rate(currentCards.failed, currentCards.attempts),
    );
  for (const item of latest.latency) {
    const prior = previous.latency.find((row) => row.label === item.label);
    if (prior?.p95 && item.p95 >= threshold.multiple * prior.p95)
      alerts.push(
        'First output p95 tripled or more · ' +
          item.label +
          ' · ' +
          prior.p95 +
          ' ms → ' +
          item.p95 +
          ' ms',
      );
  }
  for (const row of margin)
    if (row.spread < 0)
      alerts.push(
        'Negative authorized margin · ' +
          row.label +
          ' · ' +
          cash.format(row.spread / RULES.micros) +
          ' over ' +
          row.calls +
          ' calls',
      );
  for (const item of latest.capacity) {
    const prior = previous.capacity.find((row) => row.model === item.model);
    if (
      prior &&
      item.affected >= RULES.minimum &&
      item.rejected * RULES.percent >= item.attempts * threshold.pressure &&
      item.rejected * prior.attempts > prior.rejected * item.attempts
    )
      alerts.push(
        'Consider more capacity · ' +
          item.model +
          ' · full slots ' +
          rate(prior.rejected, prior.attempts) +
          ' → ' +
          rate(item.rejected, item.attempts),
      );
  }
  return alerts;
}
function Observations({ data }: { data: Comparison }) {
  const alerts = signals(data);
  const { previous, latest, through, margin } = data;
  const latency = latest.latency.some((item) =>
    previous.latency.some((row) => row.label === item.label && row.p95 > 0),
  );
  const capacity = latest.capacity.some((item) =>
    previous.capacity.some((row) => row.model === item.model),
  );
  const covered = [
    previous.activation?.activated && latest.activation && 'activation',
    previous.cards && latest.cards && 'checkouts',
    latency && 'first output',
    capacity && 'capacity',
    margin.length && 'margin',
  ].filter(Boolean);
  return (
    <>
      <p>
        Two complete UTC weeks ending before{' '}
        {new Date(through).toISOString().slice(0, 'YYYY-MM-DD'.length)}. Signup
        weeks allow seven days of follow-up. Margin uses the latest week at
        nominal parity.
      </p>
      {alerts.length ? (
        <div className="notices">
          {alerts.map((text) => (
            <mark key={text}>{text}</mark>
          ))}
        </div>
      ) : (
        <p>
          {covered.length
            ? 'No alerts for covered rules.'
            : 'No eligible comparisons yet.'}
        </p>
      )}
      <small>
        Coverage · {covered.join(', ') || 'waiting for enough accounts'}
      </small>
    </>
  );
}
export function Alerts({
  network,
  now,
  through,
}: {
  network: Operations['network'];
  now: number;
  through: number;
}) {
  const day = Math.floor(now / RULES.day);
  const monday =
    (day - ((day + threshold.mondayOffset) % RULES.week)) * RULES.day;
  const data = network?.comparison;
  const fresh =
    network &&
    data &&
    data.through === monday &&
    Math.floor(network.asOf / RULES.day) === day &&
    through === day * RULES.day &&
    !network.queue?.lagging &&
    !network.queue?.erasing;
  return (
    <section id="alerts">
      <Card>
        <h2>Weekly alerts</h2>
        {fresh ? (
          <Observations data={data} />
        ) : (
          <p>Waiting for two complete weeks of healthy reporting.</p>
        )}
      </Card>
    </section>
  );
}

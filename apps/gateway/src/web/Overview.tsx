import {
  AiChat02Icon,
  ArrowRight02Icon,
  CodeSquareIcon,
  Key01Icon,
  PlusSignIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { WELCOME_STATUS } from '@gyblos/config/desktop-login';

import { LIMITS, PROVIDERS } from '../constants';
import { History } from './Activity';
import { amount, Copy, Icon } from './common';
import { UI } from './constants';
import type { Day } from './data';
import { calendar, example, measures } from './view';
import type { Props } from './Workspace';

function monthDay(day: number) {
  return new Date(day).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
function Plot({
  width,
  height,
  path,
  x,
  max,
  chosen,
}: {
  width: number;
  height: number;
  path: string;
  x: number;
  max: number;
  chosen: Day;
}) {
  return (
    <svg
      viewBox={'0 -6 ' + width + ' ' + (height + UI.padding)}
      preserveAspectRatio="none"
      aria-label="Daily request volume"
      role="img"
    >
      <defs>
        <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#0a28f0" stopOpacity=".14" />
          <stop offset="1" stopColor="#0a28f0" stopOpacity=".01" />
        </linearGradient>
      </defs>
      {Array.from({ length: UI.lines + 1 }, (_, i) => (
        <line
          key={i}
          x1="0"
          x2={width}
          y1={(i * height) / UI.lines}
          y2={(i * height) / UI.lines}
          stroke="#e6e9ef"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <polygon
        points={'0,' + height + ' ' + path + ' ' + width + ',' + height}
        fill="url(#area)"
      />
      <polyline
        points={path}
        fill="none"
        stroke="#0a28f0"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
      <line
        x1={x}
        x2={x}
        y1="0"
        y2={height}
        stroke="#aab6ed"
        strokeDasharray="3 3"
      />
      <circle
        cx={x}
        cy={height - (height * chosen.total) / max}
        r={UI.chartRadius}
        stroke="#fff"
        strokeWidth="2"
        fill="#0a28f0"
      />
    </svg>
  );
}
function Trend({ days }: { days: Day[] }) {
  const [index, focus] = useState<number>();
  const peak = Math.max(UI.lines, ...days.map((row) => row.total));
  const max = Math.ceil(peak / UI.lines) * UI.lines;
  const width = UI.plotWidth;
  const height = UI.plotHeight;
  const point = (i: number, total: number) =>
    [(width * i) / (days.length - 1), height - (height * total) / max].join(
      ',',
    );
  const path = days.map((row, i) => point(i, row.total)).join(' ');
  const chosen = days[index ?? days.length - 1] ?? days.at(-1);
  const last = days.at(-1);
  if (!last || !chosen) return null;
  const x = (width * days.indexOf(chosen)) / (days.length - 1);
  return (
    <div className="chart">
      <div className="chart-head">
        <h2>Requests</h2>
        <span>
          {monthDay(chosen.day)}
          <b>{chosen.total} total</b>
          <span>{chosen.success} successful</span>
        </span>
      </div>
      <div className="plot">
        <div className="y-axis">
          {Array.from({ length: UI.lines + 1 }, (_, i) => (
            <span key={i}>{(max * (UI.lines - i)) / UI.lines}</span>
          ))}
        </div>
        <div className="graph">
          <Plot
            width={width}
            height={height}
            path={path}
            x={x}
            max={max}
            chosen={chosen}
          />
          <div className="samples" onMouseLeave={() => focus(undefined)}>
            {days.map((row, i) => (
              <button
                key={row.day}
                aria-label={monthDay(row.day) + ', ' + row.total + ' requests'}
                onFocus={() => focus(i)}
                onMouseEnter={() => focus(i)}
                onClick={() => focus(i)}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="x-axis">
        {days
          .filter(
            (_, i) =>
              i === 0 ||
              i === days.length - 1 ||
              i % Math.ceil(days.length / UI.lines) === 0,
          )
          .map((row) => (
            <span key={row.day}>{monthDay(row.day)}</span>
          ))}
      </div>
    </div>
  );
}
function GettingStarted({ account, models }: Props) {
  const model = models?.data.find(
    (row) => row.owned_by === PROVIDERS.GYBLOS,
  )?.id;
  const first = account.keys.every((key) => key.revoked);
  const snippet = model
    ? example(account.apiOrigin, model)
    : 'curl ' +
      account.apiOrigin +
      '/v1/models -H "Authorization: Bearer $GYBLOS_API_KEY"';
  return (
    <div className="start panel">
      <div>
        <span className="symbol">
          <Icon icon={first ? Key01Icon : CodeSquareIcon} size={UI.large} />
        </span>
        <h2>{first ? 'Make your first request' : 'Connect your app'}</h2>
        <p>
          {first
            ? 'Try a model in the browser, or create an API key to call the gateway from your app.'
            : 'Set GYBLOS_API_KEY in your environment, then run the example in your terminal.'}
        </p>
        <div className="row">
          <a href="#playground" className="primary">
            <Icon icon={AiChat02Icon} />
            Open Playground
          </a>
          <a className="secondary" href={first ? '#keys/new' : '#keys'}>
            {first ? 'Create API key' : 'Manage keys'}
          </a>
        </div>
      </div>
      <div className="snippet">
        <div>
          <span>cURL</span>
          <Copy text={snippet} label="Copy example" compact />
        </div>
        <pre>
          <code>{snippet}</code>
        </pre>
      </div>
    </div>
  );
}
function Stats({ days }: { days: Day[] }) {
  const info = measures(days);
  const coverage = info.metered === info.total;
  return (
    <div className="stats panel">
      <div>
        <span>Requests</span>
        <strong>{amount(info.total)}</strong>
        <small>{amount(info.success)} successful</small>
      </div>
      <div>
        <span>Total tokens</span>
        <strong>{amount(info.tokens)}</strong>
        <small>
          {coverage
            ? amount(info.input) + ' in · ' + amount(info.output) + ' out'
            : info.metered + ' metered requests'}
        </small>
      </div>
      <div>
        <span>Success rate</span>
        <strong>
          {info.total
            ? ((UI.pct * info.success) / info.total).toFixed(1) + '%'
            : '—'}
        </strong>
        <small>{info.total - info.success} failed or incomplete</small>
      </div>
    </div>
  );
}
export function Overview(props: Props) {
  const { account, models, credit } = props;
  const [length, change] = useState<number>(UI.week);
  const days = calendar(account.now, account.days, length);
  const today = days.at(-1)?.total ?? 0;
  const empty = !account.recent.length;
  const count = models?.data.length;
  return (
    <>
      <div className="title-row">
        <div>
          <h1>Overview</h1>
          <p>Usage across your Gyblos keys and Playground.</p>
        </div>
        {empty ? null : (
          <a className="primary" href="#keys/new">
            <Icon icon={PlusSignIcon} />
            API key
          </a>
        )}
      </div>
      {empty && <GettingStarted {...props} />}
      <div className="stats-title">
        <h2>Usage</h2>
        <div className="segmented">
          {[UI.week, LIMITS.month].map((value) => (
            <button
              key={value}
              aria-pressed={value === length}
              onClick={() => change(value)}
            >
              {value} days
            </button>
          ))}
        </div>
      </div>
      <Stats days={days} />
      <div className="usage-layout">
        <div className="panel">
          <Trend days={days} />
        </div>
        <section className="panel allowance">
          <div>
            <h2>Daily allowance</h2>
            <p className="used">
              <b>{today}</b> / {account.limit} requests
            </p>
            <progress
              max={account.limit}
              value={today}
              aria-label="Daily requests used"
            />
            <p>Resets at midnight UTC</p>
          </div>
          <a className="provider-link" href="#providers">
            <div>
              <strong>
                {count === undefined
                  ? 'Checking models'
                  : count +
                    ' ' +
                    (count === 1 ? 'model' : 'models') +
                    ' available'}
              </strong>
              <span>
                {credit?.state === WELCOME_STATUS.ELIGIBLE
                  ? 'Review welcome credit'
                  : 'Manage providers'}
              </span>
            </div>
            <Icon icon={ArrowRight02Icon} />
          </a>
        </section>
      </div>
      {!empty && <History preview rows={account.recent.slice(0, UI.spark)} />}
    </>
  );
}

import {
  Activity01Icon,
  ArrowRight02Icon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { RESULT } from '../constants';
import { Breakdown } from './Breakdown';
import { amount, Copy, date, duration, Icon, Modal } from './common';
import { BRAND_NAMES, UI } from './constants';
import type { Hit, Summary } from './data';

const labels = {
  [RESULT.OK]: 'Success',
  [RESULT.ERROR]: 'Failed',
  [RESULT.INTERRUPTED]: 'Interrupted',
  [RESULT.CANCELLED]: 'Cancelled',
  [RESULT.RUNNING]: 'Running',
} as const;
function Outcome({ hit }: { hit: Hit }) {
  return (
    <span className={'result ' + hit.status}>
      <i />
      {labels[hit.status]}
    </span>
  );
}
function Details({ hit, close }: { hit: Hit; close: () => void }) {
  return (
    <Modal title="Request details" dismiss={close}>
      <dl className="details">
        <dt>Request ID</dt>
        <dd>
          <code>{hit.id}</code>
          <Copy text={hit.id} compact label="Copy request ID" />
        </dd>
        <dt>Time</dt>
        <dd>{date(hit.started, true)}</dd>
        <dt>Result</dt>
        <dd>
          <Outcome hit={hit} />
          {hit.code && <code>HTTP {hit.code}</code>}
        </dd>
        <dt>Provider</dt>
        <dd>{BRAND_NAMES[hit.provider]}</dd>
        <dt>Model</dt>
        <dd>
          <code>{hit.model}</code>
        </dd>
        <dt>Source</dt>
        <dd>{hit.name ?? 'Playground'}</dd>
        <dt>Input tokens</dt>
        <dd>{amount(hit.input)}</dd>
        <dt>Output tokens</dt>
        <dd>{amount(hit.output)}</dd>
        <dt>First token</dt>
        <dd>{duration(hit.ttft)}</dd>
        <dt>Total time</dt>
        <dd>{duration(hit.latency)}</dd>
      </dl>
      <p className="small muted">
        A dash means the value was unavailable. The activity log does not store
        message content.
      </p>
    </Modal>
  );
}
export function History({
  rows,
  preview = false,
  filtered = false,
}: {
  rows: Hit[];
  preview?: boolean;
  filtered?: boolean;
}) {
  const [selected, show] = useState<Hit>();
  return (
    <section className="panel history">
      {preview && (
        <div className="panel-head">
          <h2>Recent requests</h2>
          <a className="text" href="#activity">
            View activity
            <Icon icon={ArrowRight02Icon} size={UI.small} />
          </a>
        </div>
      )}
      {!rows.length ? (
        <div className="empty">
          <Icon icon={Activity01Icon} size={UI.large} />
          <h3>{filtered ? 'No matching requests' : 'No requests yet'}</h3>
          <p>
            {filtered
              ? 'Try another search or status.'
              : 'Send a message in Playground or call the API to see activity here.'}
          </p>
        </div>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Model</th>
                <th>Source</th>
                <th>Status</th>
                <th>Tokens</th>
                <th>Latency</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((hit) => (
                <tr
                  key={hit.id}
                  className="row-detail"
                  onClick={() => show(hit)}
                >
                  <td>
                    <button className="table-link" onClick={() => show(hit)}>
                      {hit.model}
                    </button>
                    <span className="sub">{BRAND_NAMES[hit.provider]}</span>
                  </td>
                  <td>{hit.name ?? 'Playground'}</td>
                  <td>
                    <Outcome hit={hit} />
                  </td>
                  <td className="numeric">
                    {amount(
                      hit.input === null || hit.output === null
                        ? null
                        : hit.input + hit.output,
                    )}
                  </td>
                  <td className="numeric">{duration(hit.latency)}</td>
                  <td>{date(hit.started, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && <Details hit={selected} close={() => show(undefined)} />}
    </section>
  );
}
export function Activity({ account }: { account: Summary }) {
  const [status, filter] = useState('');
  const [term, search] = useState('');
  const rows = account.recent.filter(
    (hit) =>
      (!status || hit.status === status) &&
      [hit.model, hit.provider, hit.name ?? 'Playground', hit.id]
        .join(' ')
        .toLowerCase()
        .includes(term.toLowerCase().trim()),
  );
  return (
    <>
      <div className="title-row">
        <div>
          <h1>Activity</h1>
          <p>Inspect recent requests without storing prompts or responses.</p>
        </div>
      </div>
      <Breakdown account={account} />
      <div className="filters">
        <label className="search">
          <Icon icon={Search01Icon} />
          <input
            aria-label="Search requests"
            placeholder="Search model, key or request ID"
            value={term}
            type="search"
            onChange={(event) => search(event.target.value)}
          />
        </label>
        <select
          aria-label="Filter by status"
          value={status}
          onChange={(event) => filter(event.target.value)}
        >
          <option value="">All statuses</option>
          {Object.entries(labels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <History rows={rows} filtered={!!term || !!status} />
      <p className="muted small">
        Search covers the latest 80 requests within 30 days. Times use your
        local time zone.
      </p>
    </>
  );
}

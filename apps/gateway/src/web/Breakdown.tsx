import { useState } from 'react';

import { LIMITS, PLAYGROUND } from '../constants';
import { amount, duration } from './common';
import { BRAND_NAMES, UI } from './constants';
import type { Summary } from './data';

type Group = Summary['byModel'][number] | Summary['byKey'][number];

function label(row: Group) {
  if ('model' in row)
    return {
      id: row.provider + '/' + row.model,
      name: row.model,
      sub: BRAND_NAMES[row.provider],
    };
  return {
    id: row.keyId,
    name: row.keyId === PLAYGROUND ? 'Playground' : (row.name ?? 'Deleted key'),
    sub: row.tail ? '••••' + row.tail : 'Console',
  };
}
function GroupRow({ row }: { row: Group }) {
  const { name, sub } = label(row);
  return (
    <tr>
      <td>
        <strong title={name}>{name}</strong>
        <span className="sub">{sub}</span>
      </td>
      <td className="numeric">
        {amount(row.total)}
        <span className="sub">{row.success} successful</span>
      </td>
      <td className="numeric">
        {amount(row.input)}
        <span className="sub">{amount(row.output)} out</span>
      </td>
      <td className="numeric">
        {duration(row.ttft)}
        <span className="sub">{duration(row.latency)} total</span>
      </td>
    </tr>
  );
}
export function Breakdown({ account }: { account: Summary }) {
  const [keys, group] = useState(false);
  const [all, expand] = useState(false);
  const rows = keys ? account.byKey : account.byModel;
  if (!rows.length) return null;
  return (
    <section className="panel breakdown">
      <div className="panel-head">
        <div>
          <h2>Usage breakdown</h2>
          <span className="sub">Last {LIMITS.month} days · UTC</span>
        </div>
        <div className="segmented" role="group" aria-label="Group usage">
          <button aria-pressed={!keys} onClick={() => group(false)}>
            Models
          </button>
          <button aria-pressed={keys} onClick={() => group(true)}>
            API keys
          </button>
        </div>
      </div>
      <div className="scroll">
        <table aria-label={keys ? 'Usage by API key' : 'Usage by model'}>
          <thead>
            <tr>
              <th>{keys ? 'API key' : 'Model'}</th>
              <th className="numeric">Requests</th>
              <th className="numeric">Tokens in</th>
              <th className="numeric">Avg. first token</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, all ? rows.length : UI.spark).map((row) => (
              <GroupRow key={label(row).id} row={row} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="group-note">
        <span>Token counts and averages use reported values only.</span>
        {rows.length > UI.spark && (
          <button onClick={() => expand(!all)} aria-expanded={all}>
            {all ? 'Show less' : 'Show ' + rows.length}
          </button>
        )}
      </div>
    </section>
  );
}

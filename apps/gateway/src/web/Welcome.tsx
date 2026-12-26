import { useState } from 'react';

import { WELCOME_STATUS as W } from '@gyblos/config/desktop-login';

import { HOST, PATHS } from '../constants';
import { date, Modal, Notice, useClient } from './common';
import { UI } from './constants';
import { errorText, trial } from './data';
import type { Props } from './Workspace';

const reasons: Record<string, string> = {
  [W.OTHER]:
    'Your GitHub credit is already tied to a different buyer. Free models are still available.',
  [W.EXPIRED]: 'Your welcome credit has expired.',
  [W.FULL]: 'All welcome credits have been claimed.',
  [W.YOUNG]: 'Your GitHub account does not yet qualify for a credit.',
  [W.UNAVAILABLE]: 'The credit service is temporarily unavailable.',
};
function useClaim(refresh: Props['refresh']) {
  const { call } = useClient();
  const [show, open] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function activate() {
    setBusy(true);
    setError('');
    try {
      const result = await call(PATHS.trial, trial, { confirm: true });
      if (result.state === W.GRANTED) open(false);
      else setError(reasons[result.state] ?? 'Could not claim this credit.');
      refresh();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
    }
  }

  return { show, open, busy, error, activate };
}
export function Welcome({ credit, refresh }: Props) {
  const { show, open, busy, error, activate } = useClaim(refresh);
  if (!credit || credit.state === HOST.disabled) return null;
  const granted = credit.state === W.GRANTED;
  const eligible = credit.state === W.ELIGIBLE && !!credit.models?.length;
  return (
    <div className="welcome">
      <div className="grow">
        <h3>Welcome credit</h3>
        <p>
          {granted
            ? '$' +
              ((credit.remaining ?? 0) / UI.micros).toFixed(UI.decimals) +
              ' remaining · Expires ' +
              date(credit.expires ?? null)
            : eligible
              ? 'Available for ' + credit.models?.join(', ') + '.'
              : (reasons[credit.state] ??
                'No eligible models online right now.')}
        </p>
      </div>
      {eligible && (
        <button className="secondary" onClick={() => open(true)}>
          Review credit
        </button>
      )}
      {show && (
        <Modal
          title="Use your welcome credit here?"
          dismiss={() => open(false)}
          busy={busy}
        >
          <p>
            The current offer is $10 for 30 days, once per eligible GitHub
            account. It stays with this hosted buyer and cannot be moved to your
            desktop or CLI.
          </p>
          <p>
            After activation, your Gyblos keys can spend the credit on eligible
            models. Requests stop when it runs out. You can still use free
            models without claiming it.
          </p>
          <Notice text={error} />
          <div className="actions">
            <button
              className="secondary"
              disabled={busy}
              onClick={() => open(false)}
            >
              Cancel
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void activate()}
            >
              {busy ? 'Activating…' : 'Claim on this buyer'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

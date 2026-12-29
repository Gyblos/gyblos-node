import { GiftIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import {
  WELCOME_STATUS as W,
  WELCOME_OFFER,
} from '@gyblos/config/desktop-login';

import { HOST, PATHS } from '../constants';
import { Confirmation, date, Icon, useClient } from './common';
import { Button } from './components/ui/button';
import { errorText, trial } from './data';
import { ACTION, useInteractions } from './interactions';
import { creditAmount } from './view';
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
  const activity = useInteractions();
  const { call } = useClient();
  const [show, open] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function activate() {
    activity?.action(ACTION.CLAIM);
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
    <div className="flex flex-wrap items-center gap-3 border-t bg-accent/40 px-5 py-4">
      <Icon icon={GiftIcon} />
      <div className="min-w-0 flex-1 basis-48">
        <h3>Welcome credit</h3>
        <p className="mt-0.5 text-[13px]">
          {granted
            ? creditAmount(credit.remaining ?? 0) +
              ' remaining · Expires ' +
              date(credit.expires ?? null)
            : eligible
              ? 'Available for ' + credit.models?.join(', ') + '.'
              : (reasons[credit.state] ??
                'No eligible models online right now.')}
        </p>
      </div>
      {eligible && (
        <Button variant="outline" size="sm" onClick={() => open(true)}>
          Review credit
        </Button>
      )}
      {show && (
        <Confirmation
          title="Use your welcome credit here?"
          dismiss={() => open(false)}
          busy={busy}
          error={error}
          action={busy ? 'Activating…' : 'Claim on this buyer'}
          confirm={() => void activate()}
        >
          <p>
            The current offer is {creditAmount(WELCOME_OFFER.valueUsdMicros)}{' '}
            for {WELCOME_OFFER.grantTtlDays} days, once per eligible GitHub
            account. It stays with this hosted buyer and cannot be moved to your
            desktop or CLI.
          </p>
          <p>
            After activation, your Gyblos keys can spend the credit on eligible
            models. Requests stop when it runs out. You can still use free
            models without claiming it.
          </p>
        </Confirmation>
      )}
    </div>
  );
}

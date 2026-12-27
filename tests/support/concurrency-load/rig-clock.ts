import type { CliE2eHost } from '../cli-e2e-host';
import { LOAD } from './constants';

type Rig = Pick<CliE2eHost, 'renewLogins'> & {
  chain: Pick<CliE2eHost['chain'], 'sync'> & {
    vm: Pick<CliE2eHost['chain']['vm'], 'advance'>;
  };
};

export function keepRigCurrent(rig: Rig, renewMs: number = LOAD.loginRenewMs) {
  let failures = 0;
  let renewal = Promise.resolve();
  const timers = [
    setInterval(() => {
      renewal = renewal
        .then(() => rig.renewLogins())
        .catch(() => {
          failures++;
        });
    }, renewMs),
    setInterval(() => {
      rig.chain.sync();
      rig.chain.vm.advance(LOAD.slotsPerTick);
    }, LOAD.chainTickMs),
  ];
  return {
    failures: () => failures,
    stop: async () => {
      for (const timer of timers) clearInterval(timer);
      await renewal;
    },
  };
}

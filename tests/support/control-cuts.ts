import type { Connection } from '@number0/iroh';

import { cutEndpoint, type ControlCut } from './control-cut-endpoint';
import { nativeControlFixture } from './native-control';
import { within } from './native-fixture';

export async function cutControlFixture() {
  const cuts: ControlCut[] = [];
  const seen = { connections: 0, questions: 0, open: new Set<Connection>() };
  const dialed = new Set<Connection>();
  const run = await nativeControlFixture(5000, (seller) =>
    cutEndpoint(
      seller,
      (...steps) =>
        cuts[0] && steps.includes(cuts[0]) ? cuts.shift() : undefined,
      seen,
    ),
  );
  const connect = run.buyer.connect.bind(run.buyer);
  run.buyer.connect = async (...args) => {
    const connection = await connect(...args);
    dialed.add(connection);
    return connection;
  };
  return Object.assign(run, {
    cuts,
    seen: () => ({ connections: seen.connections, questions: seen.questions }),
    dialed: () => [...dialed],
    async hangUp() {
      for (const connection of seen.open) connection.close(0n, []);
      await within(Promise.all([...dialed].map((one) => one.closed())));
      seen.open.clear();
      dialed.clear();
    },
  });
}

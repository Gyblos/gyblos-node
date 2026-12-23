import type { Connection, Endpoint, Incoming } from '@number0/iroh';

import {
  CONTROL_CUTS,
  cutEndpoint,
  type ControlCut,
} from './control-cut-endpoint';
import { nativeControlFixture } from './native-control';
import { within } from './native-fixture';

function repeatRefused(seller: Endpoint) {
  const acceptNext = seller.acceptNext.bind(seller);
  const repeated: Incoming[] = [];
  seller.acceptNext = async () => {
    const again = repeated.pop();
    if (again) return again;
    const incoming = await acceptNext();
    if (!incoming) return incoming;
    const refuse = incoming.refuse.bind(incoming);
    incoming.refuse = async () => {
      await refuse();
      incoming.refuse = async () => {};
      repeated.push(incoming);
    };
    return incoming;
  };
}

export async function cutControlFixture(repeated = false) {
  const cuts: ControlCut[] = [];
  const seen = { questions: 0, open: new Set<Connection>() };
  const dialed = new Set<Connection>();
  let dials = 0;
  let refusing = false;
  const next = (...steps: ControlCut[]) => {
    if (steps.includes(CONTROL_CUTS.DIAL))
      return refusing ? CONTROL_CUTS.DIAL : undefined;
    return cuts[0] && steps.includes(cuts[0]) ? cuts.shift() : undefined;
  };
  const run = await nativeControlFixture(5000, (seller) => {
    if (repeated) repeatRefused(seller);
    cutEndpoint(seller, next, seen);
  });
  const connect = run.buyer.connect.bind(run.buyer);
  run.buyer.connect = async (...args) => {
    dials++;
    refusing = cuts[0] === CONTROL_CUTS.DIAL;
    if (refusing) cuts.shift();
    const connection = await connect(...args);
    dialed.add(connection);
    return connection;
  };
  return Object.assign(run, {
    cuts,
    seen: () => ({ connections: dials, questions: seen.questions }),
    dialed: () => [...dialed],
    async hangUp() {
      for (const connection of seen.open) connection.close(0n, []);
      await within(Promise.all([...dialed].map((one) => one.closed())));
      seen.open.clear();
      dialed.clear();
    },
  });
}

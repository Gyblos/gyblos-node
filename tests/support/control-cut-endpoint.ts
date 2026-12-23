import { setTimeout as delay } from 'node:timers/promises';

import type { BiStream, Connection, Endpoint } from '@number0/iroh';

import { CONTROL_ALPN } from '@gyblos/protocol/constants';

export const CONTROL_CUTS = {
  DIAL: 'the connection is being opened',
  OPENED: 'the connection has just opened',
  SENDING: 'the question is being sent',
  ANSWERING: 'the seller is about to answer',
  HALFWAY: 'half of the answer has arrived',
  LATE: 'the seller takes long to answer',
  SILENT: 'the seller never answers',
  INVALID: 'the seller answers with something that is not an answer',
} as const;
export type ControlCut = (typeof CONTROL_CUTS)[keyof typeof CONTROL_CUTS];
export const CONTROL_CUT_LATE_MS = 700;
const FLUSH_MS = 50;

type NextCut = (...steps: ControlCut[]) => ControlCut | undefined;
interface ControlWatch {
  connections: number;
  questions: number;
  open: Set<Connection>;
}

export function cutEndpoint(
  seller: Endpoint,
  next: NextCut,
  watch: ControlWatch = { connections: 0, questions: 0, open: new Set() },
) {
  const acceptNext = seller.acceptNext.bind(seller);
  seller.acceptNext = async () => {
    for (;;) {
      const incoming = await acceptNext();
      if (!incoming) return incoming;
      if (next(CONTROL_CUTS.DIAL)) {
        watch.connections++;
        await incoming.refuse();
        continue;
      }
      const accept = incoming.accept.bind(incoming);
      incoming.accept = async () => {
        const accepting = await accept();
        const connect = accepting.connect.bind(accepting);
        accepting.connect = async () => {
          const connection = await connect();
          if (Buffer.from(connection.alpn()).toString() === CONTROL_ALPN)
            cutConnection(connection, next, watch);
          return connection;
        };
        return accepting;
      };
      return incoming;
    }
  };
}

function cutConnection(
  connection: Connection,
  next: NextCut,
  watch: ControlWatch,
) {
  watch.connections++;
  watch.open.add(connection);
  if (next(CONTROL_CUTS.OPENED)) connection.close(0n, []);
  const acceptBi = connection.acceptBi.bind(connection);
  connection.acceptBi = async () => {
    const stream = await acceptBi();
    watch.questions++;
    if (next(CONTROL_CUTS.SENDING)) connection.close(0n, []);
    const cut = next(
      CONTROL_CUTS.ANSWERING,
      CONTROL_CUTS.HALFWAY,
      CONTROL_CUTS.LATE,
      CONTROL_CUTS.SILENT,
      CONTROL_CUTS.INVALID,
    );
    return cut ? cutAnswer(connection, stream, cut) : stream;
  };
}

function cutAnswer(
  connection: Connection,
  { recv, send }: BiStream,
  cut: ControlCut,
) {
  return {
    recv,
    send: {
      writeAll: async (bytes: number[]) => {
        if (cut === CONTROL_CUTS.INVALID)
          return send.writeAll([
            ...bytes.slice(0, 4),
            ...bytes.slice(4).fill(0),
          ]);
        if (cut === CONTROL_CUTS.SILENT) await connection.closed();
        if (cut === CONTROL_CUTS.LATE) await delay(CONTROL_CUT_LATE_MS);
        if (cut === CONTROL_CUTS.HALFWAY) {
          await send.writeAll(bytes.slice(0, bytes.length / 2));
          await delay(FLUSH_MS);
        }
        connection.close(0n, []);
        throw new Error('Synthetic connection cut');
      },
      finish: () => send.finish(),
      reset: (code: bigint) => send.reset(code),
    },
  } as unknown as BiStream;
}

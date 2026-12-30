import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { answerBuyerChallenge } from '@gyblos/buyer/buyer-proof';
import { LOCALHOST } from '@gyblos/config';

export interface GatewayRequest {
  readonly path: string;
  readonly body: string;
  readonly startedAt: number;
  endedAt?: number;
  status?: number;
  failure?: string;
  closedByTool?: boolean;
}

const FAILURE_CHARACTERS = 400;
const LAST_EVENTS: readonly unknown[] = [
  'response.completed',
  'response.incomplete',
  'message_stop',
];

function streamReader() {
  const decoder = new TextDecoder();
  let rest = '';
  let ended = false;
  let failure: string | undefined;
  const read = (line: string) => {
    if (!line.startsWith('data: ')) return;
    const data = line.slice('data: '.length).trim();
    if (data === '[DONE]') {
      ended = true;
      return;
    }
    let event: { type?: unknown; error?: unknown } | null;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (LAST_EVENTS.includes(event?.type)) ended = true;
    if (event?.type === 'response.failed' || event?.error)
      failure ??= data.slice(0, FAILURE_CHARACTERS);
  };
  return {
    add(part: Buffer) {
      const lines = (rest + decoder.decode(part, { stream: true })).split('\n');
      rest = lines.pop()!;
      lines.forEach(read);
    },
    failure() {
      read(rest);
      return failure ?? (ended ? undefined : 'The answer has no end');
    },
  };
}

export async function agentGateway(
  target: string,
  socketPath: string,
  token?: string,
) {
  const requests: GatewayRequest[] = [];
  const outside: string[] = [];
  const sockets = new Set<Socket>();
  const { hostname, port } = new URL(target);

  const forward = (
    incoming: IncomingMessage,
    response: ServerResponse,
    body: Buffer,
  ) => {
    const row: GatewayRequest = {
      path: new URL(incoming.url ?? '/', target).pathname,
      body: body.toString('utf8'),
      startedAt: performance.now(),
    };
    requests.push(row);
    const finish = (status: number, failure?: string) => {
      row.endedAt ??= performance.now();
      row.status ??= status;
      if (failure !== undefined) row.failure ??= failure;
    };
    const outgoing = httpRequest(
      {
        hostname,
        port,
        path: incoming.url,
        method: incoming.method,
        headers: { ...incoming.headers, host: new URL(target).host },
      },
      (answer) => {
        const status = answer.statusCode ?? 0;
        row.status = status;
        let failure = '';
        const stream = answer.headers['content-type']?.includes('event-stream')
          ? streamReader()
          : undefined;
        answer.on('data', (part: Buffer) => {
          stream?.add(part);
          if (status >= 400 && failure.length < FAILURE_CHARACTERS)
            failure += part.toString('utf8');
        });
        answer.on('end', () =>
          finish(
            status,
            status >= 400
              ? failure.slice(0, FAILURE_CHARACTERS)
              : stream?.failure(),
          ),
        );
        answer.on('error', (error) => {
          finish(status, error.message);
          response.destroy();
        });
        response.writeHead(status, answer.headers);
        answer.pipe(response);
      },
    );
    outgoing.on('error', (error) => {
      finish(0, error.message);
      response.destroy();
    });
    response.on('close', () => {
      if (!response.writableEnded) {
        if (row.endedAt === undefined) row.closedByTool = true;
        finish(row.status ?? 0);
        outgoing.destroy();
      }
    });
    outgoing.end(body);
  };

  const listener = (incoming: IncomingMessage, response: ServerResponse) => {
    if (answerBuyerChallenge(token, incoming, response)) return;
    if (/^https?:/.test(incoming.url ?? '')) {
      outside.push(new URL(incoming.url!).host);
      response.writeHead(403).end();
      return;
    }
    const parts: Buffer[] = [];
    incoming.on('data', (part: Buffer) => parts.push(part));
    incoming.on('end', () => forward(incoming, response, Buffer.concat(parts)));
  };
  const open = (listen: (server: Server, done: () => void) => void) => {
    const server = createServer(listener);
    server.on('connect', (incoming, socket) => {
      outside.push(incoming.url ?? '');
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    return new Promise<Server>((resolve, reject) => {
      server.once('error', reject);
      listen(server, () => resolve(server));
    });
  };
  const tcp = await open((server, done) => server.listen(0, LOCALHOST, done));
  const local = await open((server, done) => server.listen(socketPath, done));
  const bound = tcp.address() as AddressInfo;
  return {
    port: bound.port,
    origin: `http://${LOCALHOST}:${bound.port}`,
    socketPath,
    requests,
    outside,
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        [tcp, local].map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      );
    },
  };
}
export type AgentGateway = Awaited<ReturnType<typeof agentGateway>>;

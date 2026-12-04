import { parseArgs } from 'node:util';

import {
  GATEWAY_DEFAULTS,
  GATEWAY_SHARING_NOTICE,
  GATEWAY_TUNNEL_NOTICE,
} from '@gyblos/buyer/gateway-constants';
import { superviseTunnel, tunnelCode } from '@gyblos/buyer/gateway-tunnel';
import {
  CONNECTOR_WORKER,
  connectorWorker,
} from '@gyblos/buyer/gateway-tunnel-connector';
import {
  TUNNEL_CODES,
  TUNNEL_COMMANDS,
} from '@gyblos/buyer/gateway-tunnel-constants';
import {
  httpsOrigin,
  readTunnelState,
  stopTunnel,
} from '@gyblos/buyer/gateway-tunnel-state';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';

import { foregroundNotice } from './buyer-tunnel-output';
import { launchConnector } from './buyer-tunnel-worker';

const HELP = `Usage: gyblos buyer tunnel start --public-url https://<hostname> [--port <port>] [--upstream-port <port>]
       gyblos buyer tunnel status [--json]
       gyblos buyer tunnel stop
${GATEWAY_SHARING_NOTICE}
Gyblos records and displays structural counts, spending per key and status flags. It never records prompts or responses.
${GATEWAY_TUNNEL_NOTICE}
`;

function ignoreOutputError() {}

function writeLine(stream: NodeJS.WriteStream, line: string) {
  if (stream.destroyed) return;
  if (!stream.listeners('error').includes(ignoreOutputError))
    stream.once('error', ignoreOutputError);
  stream.write(line);
}

function out(line: string) {
  writeLine(process.stdout, line);
}

function err(line: string) {
  writeLine(process.stderr, line);
}

function port(raw: string | undefined, fallback: number) {
  if (raw === undefined) return fallback;
  if (
    !/^\d{1,5}$/.test(raw) ||
    Number(raw) < 1 ||
    Number(raw) > GATEWAY_DEFAULTS.maxPort
  )
    throw new Error(TUNNEL_CODES.OPTIONS);
  return Number(raw);
}

export async function main(args: readonly string[]) {
  if (args.length === 1 && args[0] === CONNECTOR_WORKER) {
    process.exitCode = await connectorWorker();
    return;
  }
  if (args.length === 1 && ['-h', '--help'].includes(args[0]!)) {
    out(HELP);
    return;
  }
  try {
    const [command, ...rest] = args;
    const { values } = (() => {
      try {
        return parseArgs({
          args: rest,
          options: {
            'public-url': { type: 'string' },
            port: { type: 'string' },
            'upstream-port': { type: 'string' },
            json: { type: 'boolean' },
          },
        });
      } catch {
        throw new Error(TUNNEL_CODES.OPTIONS);
      }
    })();
    const layout = buyerTunnelLayout(process.env);
    if (command === TUNNEL_COMMANDS.START && !values.json) {
      const publicUrl = httpsOrigin(values['public-url']);
      if (!publicUrl) throw new Error(TUNNEL_CODES.OPTIONS);
      await superviseTunnel(
        {
          publicUrl,
          port: port(values.port, GATEWAY_DEFAULTS.port),
          upstreamPort: port(
            values['upstream-port'],
            GATEWAY_DEFAULTS.upstreamPort,
          ),
        },
        {
          environment: process.env,
          out: foregroundNotice(process.stdout.fd),
          err: foregroundNotice(process.stderr.fd),
        },
        launchConnector,
      );
      return;
    }
    if (Object.keys(values).some((key) => key !== 'json'))
      throw new Error(TUNNEL_CODES.OPTIONS);
    if (command === TUNNEL_COMMANDS.STATUS) {
      const state = await readTunnelState(layout);
      if (state) {
        const { instance: _instance, ...report } = state;
        out(
          values.json
            ? JSON.stringify({ running: true, ...report }) + '\n'
            : `Connector ${state.ready ? 'ready' : 'starting or reconnecting'} · configured public URL ${state.publicUrl}\n`,
        );
      } else out(values.json ? '{"running":false}\n' : 'Tunnel stopped.\n');
      return;
    }
    if (command === TUNNEL_COMMANDS.STOP && !values.json) {
      await stopTunnel(layout);
      out('Tunnel stopped.\n');
      return;
    }
    throw new Error(TUNNEL_CODES.OPTIONS);
  } catch (error) {
    err(tunnelCode(error) + '\n');
    process.exitCode = 1;
  }
}

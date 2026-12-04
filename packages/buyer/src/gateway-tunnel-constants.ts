import { TIMEOUTS } from '@gyblos/config';
import { GATEWAY_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';

import { GATEWAY_REQUEST_BACKSTOP_MS } from './gateway/constants';

export const TUNNEL = {
  version: '2026.12.0',
  provider: 'cloudflare',
  guardianListenerDescriptor: 4,
  tokenEnvironment: GATEWAY_TUNNEL_SIDECAR.TOKEN_ENVIRONMENT,
  maxArtifact: 100_663_296,
  maxState: 16384,
  maxToken: GATEWAY_TUNNEL_SIDECAR.MAX_TOKEN,
  downloadMs: 90000,
  startupMs: 45000,
  stopMs: GATEWAY_REQUEST_BACKSTOP_MS + TIMEOUTS.stop + TIMEOUTS.stop,
  pollMs: 250,
  sampleMs: 2000,
  maxSilenceMs: 15000,
} as const;

export const TUNNEL_ASSETS = {
  'darwin-x64': {
    name: 'cloudflared-darwin-amd64.tgz',
    digest: '09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7',
    executableDigest:
      '0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b',
  },
  'darwin-arm64': {
    name: 'cloudflared-darwin-arm64.tgz',
    digest: '898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60',
    executableDigest:
      '95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc',
  },
  'linux-x64': {
    name: 'cloudflared-linux-amd64',
    digest: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
  },
  'linux-arm64': {
    name: 'cloudflared-linux-arm64',
    digest: '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
  },
  'win32-x64': {
    name: 'cloudflared-windows-amd64.exe',
    digest: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
  },
} as const;

export const TUNNEL_COMMANDS = {
  START: 'start',
  STATUS: 'status',
  STOP: 'stop',
} as const;
export const TUNNEL_CODES = {
  OPTIONS: 'TUNNEL_OPTIONS_INVALID',
  ACQUIRE: GATEWAY_TUNNEL_SIDECAR.ACQUISITION_ERROR,
  TOKEN: 'TUNNEL_TOKEN_UNAVAILABLE',
  STATE: 'TUNNEL_STATE_UNAVAILABLE',
  READY: 'TUNNEL_NOT_READY',
  EXIT: 'TUNNEL_CONNECTOR_EXITED',
  STOP: 'TUNNEL_STOP_FAILED',
} as const;

export type TunnelCode = (typeof TUNNEL_CODES)[keyof typeof TUNNEL_CODES];

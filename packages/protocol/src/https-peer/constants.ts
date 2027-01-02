import { SESSION_BLOCKS } from '../batch/blocks';
import {
  BATCH_CHANNEL,
  SESSION_STOP,
  SESSION_TOP_UP,
} from '../batch/constants';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
  GYBLOS_ALPN,
  RECEIPT_CHANNEL,
} from '../constants';

export {
  P2P_ROLES as HTTPS_PEER_ROLES,
  type P2PRole as HttpsPeerRole,
} from '../constants';

export const HTTPS_PEER = {
  scheme: 'https',
  maxOriginCharacters: 261,
  domain: 'gyblos/https-peer/v1\n',
  exporterLabel: 'EXPORTER-Channel-Binding',
  exporterLength: 32,
  method: 'POST',
  connectPath: '/v1/peer/connect',
  streamPath: '/v1/peer/stream',
  buyerHeader: 'x-gyblos-buyer-node',
  alpnHeader: 'x-gyblos-alpn',
  proofHeader: 'x-gyblos-proof',
} as const;

export const PEER_ALPNS = [
  GYBLOS_ALPN,
  CONTROL_ALPN,
  FREE_EXECUTION.alpn,
  FREE_STREAM.alpn,
  RECEIPT_CHANNEL.alpn,
  BATCH_CHANNEL.alpn,
  SESSION_BLOCKS.alpn,
  SESSION_BLOCKS.windowAlpn,
  SESSION_STOP.alpn,
  SESSION_TOP_UP.alpn,
] as const;

export const RESERVED_SUFFIXES = [
  'alt',
  'arpa',
  'corp',
  'example',
  'home',
  'internal',
  'intranet',
  'invalid',
  'lan',
  'local',
  'localdomain',
  'localhost',
  'onion',
  'private',
  'test',
] as const;

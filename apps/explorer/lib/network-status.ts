// Owns the shape of the discovery index's network status (GET /v1/network): every registered or recently
// seen seller and whether it is online now, offline (seen before, no live presence) or unpublished
// (never seen, or its catalog withdrawn while the index keeps it). `truncated` means a source hit its cap:
// nodes, counts or models may be incomplete. Checked at the boundary; exact keys, nothing private. Pure, no I/O.
import { NODE_STATE } from './constants';
import {
  flag,
  list,
  nullable,
  num,
  record,
  SourceShapeError,
  text,
  timestamp,
} from './validate';

export const NODE_STATES = [
  NODE_STATE.online,
  NODE_STATE.offline,
  NODE_STATE.unpublished,
] as const;
export type NodeState = (typeof NODE_STATES)[number];

export interface GithubAccount {
  account: string;
  gist: string;
}
export interface NetworkNode {
  nodeId: string;
  state: NodeState;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  models: string[];
  name: string | null;
  github: GithubAccount | null;
}
export interface NetworkStatus {
  counts: {
    total: number;
    online: number;
    offline: number;
    unpublished: number;
  };
  nodes: NetworkNode[];
  truncated: boolean;
  generatedAt: number;
}

function state(value: unknown): NodeState {
  const read = text(value, 'node.state');
  const known = NODE_STATES.find((candidate) => candidate === read);
  if (!known) throw new SourceShapeError('node.state');
  return known;
}
function github(value: unknown): GithubAccount | null {
  if (value === undefined || value === null) return null;
  const source = record(value, 'node.github');
  return {
    account: text(source.account, 'node.github.account'),
    gist: text(source.gist, 'node.github.gist'),
  };
}
const time = (value: unknown, where: string) =>
  nullable(value, (present) => timestamp(present, where));

function node(value: unknown): NetworkNode {
  const source = record(value, 'node');
  return {
    nodeId: text(source.nodeId, 'node.nodeId'),
    state: state(source.state),
    firstSeenAt: time(source.firstSeenAt, 'node.firstSeenAt'),
    lastSeenAt: time(source.lastSeenAt, 'node.lastSeenAt'),
    models: list(source.models, 'node.models').map((model) =>
      text(model, 'node.model'),
    ),
    name: nullable(source.name, (present) => text(present, 'node.name')),
    github: github(source.github),
  };
}

export function parseNetworkStatus(value: unknown): NetworkStatus {
  const source = record(value, 'network');
  const counts = record(source.counts, 'network.counts');
  const count = (key: string) => num(counts[key], `network.counts.${key}`);
  return {
    counts: {
      total: count('total'),
      online: count('online'),
      offline: count('offline'),
      unpublished: count('unpublished'),
    },
    nodes: list(source.nodes, 'network.nodes').map(node),
    truncated: flag(source.truncated, 'network.truncated'),
    generatedAt: timestamp(source.generatedAt, 'network.generatedAt'),
  };
}

// The sellers not online now, most recently seen first (the index's own order is kept).
export const notOnline = (status: NetworkStatus) =>
  status.nodes.filter((entry) => entry.state !== 'online');

export const normalizeNetwork = (
  status: NetworkStatus | null,
): NetworkStatus | null =>
  status && {
    ...status,
    nodes: status.nodes.map((node) => ({
      ...node,
      name: node.name ?? null,
      github: node.github ?? null,
    })),
  };

export function listedOnline(
  status: NetworkStatus | null,
  listed: readonly string[],
): NetworkStatus | null {
  if (!status) return null;
  const online = new Set(listed);
  const counts = { ...status.counts };
  const nodes = status.nodes.map((node) => {
    const state: NodeState = online.has(node.nodeId)
      ? NODE_STATE.online
      : node.state === NODE_STATE.online
        ? NODE_STATE.offline
        : node.state;
    counts[node.state] -= 1;
    counts[state] += 1;
    return state === node.state ? node : { ...node, state };
  });
  const known = new Set(status.nodes.map((node) => node.nodeId));
  const unknown = [...online].filter((nodeId) => !known.has(nodeId)).length;
  if (!status.truncated) {
    counts.online += unknown;
    counts.total += unknown;
    return { ...status, counts, nodes };
  }
  counts.online = online.size;
  counts.total = Math.max(counts.total, online.size + counts.unpublished);
  counts.offline = counts.total - online.size - counts.unpublished;
  return { ...status, counts, nodes };
}

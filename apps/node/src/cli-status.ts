// `gyblos seller status`: whether this home's seller is running, what it serves and how much it answered,
// read from the background service, the daemon's status.json and its signed receipts. Read-only; with
// --online it also looks the NodeId up in the discovery index, paging sellers by model only, then asks
// for this NodeId's public uptime (the NodeId the daemon already publishes to that index) and GitHub claim.
// Prints counts, codes, public identifiers and URL origins; never a prompt, a buyer, a key, the home
// location or a value from the environment.
import { runMode } from '@gyblos/config';
import { RECEIPT_STORAGE, SELLER_DAEMON_STATES } from '@gyblos/node/constants';
import {
  readSellerRentTotals,
  type SellerRentTotals,
} from '@gyblos/payments-upto/seller-rent-state';

import { failureEntry } from './cli-failure';
import { offerCapacity, solAmount, urlOrigin } from './cli-format';
import { codeHint } from './cli-hints';
import { jsonFailure, jsonSuccess } from './cli-json';
import {
  commandsFor,
  LISTING,
  nextStep,
  sellerCommand,
  type Listing,
} from './cli-next';
import { discoveryLine, indexLines } from './cli-status-discovery';
import {
  activityReport,
  daemonDocument,
  iso,
  line,
  receiptQueueReport,
  statusDocument,
  transportLines,
  usageReport,
  type DiscoveryDocument,
  type StatusDocumentInput,
} from './cli-status-document';
import { githubLine } from './cli-status-github';
import { updateNotice } from './cli-update';
import {
  EXIT,
  SERVICE_STATES,
  STATUS_RESULTS,
  type ServiceState,
  type StatusResult,
} from './constants';
import {
  discoverySettings,
  homeEnvironmentOf,
  sellerIdentity,
  type SellerOutput,
} from './seller-home';
import type { DaemonStatus, StatusOffer } from './status';
import {
  defaultStatusSystem,
  inContainer,
  legacyService,
  readDaemonStatus,
  serviceState,
  type DaemonFile,
  type StatusSystem,
} from './status-system';

type StatusOutput = SellerOutput;
type HomeEnvironment = StatusOutput['env'];

function daemonLine(daemon: DaemonFile) {
  if (daemon.kind === 'missing') return 'never started in this home';
  if (daemon.kind === 'unreadable') return 'status file unreadable';
  const { status } = daemon;
  const phase = status.phase ? ` (${status.phase})` : '';
  const code = status.code ? `: ${status.code}` : '';
  return `${status.state}${phase}${code}, written ${iso(daemon.updatedAt)}`;
}

// The failure to explain: this status's own, or the previous start's while it restarts.
function failureOf(service: ServiceState, status: DaemonStatus | undefined) {
  if (
    status?.state === SELLER_DAEMON_STATES.FAILED ||
    (status?.state === SELLER_DAEMON_STATES.WAITING &&
      service !== SERVICE_STATES.INACTIVE)
  )
    return { code: status.code, phase: status.phase };
  if (status?.state === SELLER_DAEMON_STATES.STARTING)
    return status.lastFailure;
  return undefined;
}

function result(
  service: ServiceState,
  status: DaemonStatus | undefined,
): StatusResult {
  if (service === SERVICE_STATES.INACTIVE) return STATUS_RESULTS.STOPPED;
  if (status?.state === SELLER_DAEMON_STATES.WAITING)
    return service === SERVICE_STATES.ACTIVE
      ? STATUS_RESULTS.WAITING
      : STATUS_RESULTS.NOT_CONFIRMED;
  if (failureOf(service, status)) return STATUS_RESULTS.FAILING;
  if (service === SERVICE_STATES.ACTIVE)
    return status?.state === SELLER_DAEMON_STATES.READY
      ? STATUS_RESULTS.RUNNING
      : STATUS_RESULTS.STARTING;
  return STATUS_RESULTS.NOT_CONFIRMED;
}

const nextFor = (
  listing: Listing,
  owner: string,
  output: Pick<StatusOutput, 'env'>,
  discovery: Awaited<ReturnType<typeof discoverySettings>>,
) => nextStep(listing, owner, runMode(output.env), discovery?.network);

function statusUpdate(
  output: StatusOutput,
  system: StatusSystem,
  discovery: Promise<Awaited<ReturnType<typeof discoverySettings>>>,
) {
  return updateNotice(
    output.env,
    system.fetch,
    runMode(output.env),
    system.platform,
    discovery.then((settings) => settings?.network),
  );
}

interface StatusHeaderInput {
  identity: { nodeId: string; owner: string };
  service: ServiceState;
  daemon: DaemonFile;
  offers: readonly StatusOffer[];
  requests: number | undefined;
  listing: DiscoveryDocument;
  legacy: boolean;
  rentRecovery: SellerRentTotals;
  output: StatusOutput;
}

function statusHeader(input: StatusHeaderInput) {
  const container = inContainer(input.output.env);
  const lines = [
    `Seller ${input.identity.nodeId}\n`,
    line('owner', input.identity.owner),
    line('service', container ? `${input.service} (container)` : input.service),
  ];
  if (input.legacy)
    lines.push(
      `  This service was installed by an older release, or its definition cannot be read: reinstall it with \`${sellerCommand(runMode(input.output.env), 'seller service uninstall')}\`, then \`${sellerCommand(runMode(input.output.env), 'seller service install')}\`.\n`,
    );
  lines.push(line('daemon', daemonLine(input.daemon)));
  lines.push(transportLines(input.daemon));
  lines.push(
    line(
      'rent',
      `recovered ${solAmount(input.rentRecovery.lamports)} SOL from ${input.rentRecovery.channels} channel(s)`,
    ),
  );
  for (const offer of input.offers)
    lines.push(
      line(
        'offer',
        `${offer.modelId} via ${offer.engine}: ${offer.listed ? 'serving' : 'not serving yet'}${offerCapacity(offer.maxConcurrentRequests)}`,
      ),
    );
  if (input.requests !== undefined)
    lines.push(
      line(
        'at once',
        `up to ${input.requests} answer${input.requests === 1 ? '' : 's'}`,
      ),
    );
  lines.push(
    line(
      'discovery',
      commandsFor(runMode(input.output.env), input.listing.text),
    ),
  );
  lines.push(indexLines(input.listing));
  return lines;
}

function receiptsAndActivity(
  receipts: { text: string },
  activity: { text: string },
) {
  return [
    `Activity, from signed receipts (pending protected; at most ${RECEIPT_STORAGE.maxEntries} uploaded kept):\n`,
    receipts.text,
    activity.text,
  ];
}

function summarizeStatus(input: {
  verdict: StatusResult;
  failure: { code?: string; phase?: string } | undefined;
  listing: DiscoveryDocument;
  owner: string;
  output: StatusOutput;
  discovery: Awaited<ReturnType<typeof discoverySettings>>;
  available: string | undefined;
}) {
  const lines: string[] = [];
  let failureLine: string | undefined;
  if (input.failure) {
    const where = input.failure.phase ? ` at ${input.failure.phase}` : '';
    const code = input.failure.code ?? 'no static code; see the daemon log';
    const help = input.failure.code
      ? codeHint(input.failure.code, input.output.env, input.discovery?.network)
      : '';
    failureLine = `${code}${help ? ` (${help})` : ''}`;
    if (input.verdict === STATUS_RESULTS.WAITING)
      lines.push(
        `  Waiting for the engine: ${failureLine}\n`,
        `  ${commandsFor(runMode(input.output.env), 'The seller keeps trying by itself. If the engine already runs, compare the url and model in config.toml with it, run `gyblos doctor`, then restart the seller.')}\n`,
      );
    else if (input.verdict === STATUS_RESULTS.NOT_CONFIRMED)
      lines.push(`  It was waiting for the engine: ${failureLine}\n`);
    else lines.push(`  The last start failed${where}: ${failureLine}\n`);
  }
  let next: string | undefined;
  if (input.verdict === STATUS_RESULTS.RUNNING) {
    next = nextFor(
      input.listing.listing,
      input.owner,
      input.output,
      input.discovery,
    );
    if (input.listing.listing === LISTING.LISTED)
      lines.push('Selling: buyers can find this seller in the index.\n');
    else if (next) lines.push(`Next: ${next}\n`);
  }
  if (input.verdict === STATUS_RESULTS.NOT_CONFIRMED)
    lines.push(
      '  Without a service, status.json shows the last state written; a stopped seller may still read "ready".\n',
    );
  if (input.available) lines.push(`Update: ${input.available}\n`);
  return { lines, failure: input.failure, failureLine, next };
}

interface StatusJsonInput {
  output: StatusOutput;
  legacyService: boolean;
  identity: { nodeId: string; owner: string };
  service: ServiceState;
  daemon: DaemonFile;
  daemonStatus: DaemonStatus | undefined;
  listing: DiscoveryDocument;
  online: boolean;
  receipts: { data: Record<string, unknown> };
  activity: { data: Record<string, unknown> };
  usage: StatusDocumentInput['usage'];
  result: StatusResult;
  summary: ReturnType<typeof summarizeStatus>;
  available: string | undefined;
}

function emitStatusJson(input: StatusJsonInput) {
  jsonSuccess(
    input.output,
    statusDocument({
      nodeId: input.identity.nodeId,
      owner: input.identity.owner,
      service: input.service,
      container: inContainer(input.output.env),
      legacyService: input.legacyService,
      daemon: input.daemon,
      daemonStatus: input.daemonStatus,
      listing: input.listing,
      online: input.online,
      receipts: input.receipts,
      activity: input.activity,
      usage: input.usage,
      result: input.result,
      failure: input.summary.failure,
      failureLine: input.summary.failureLine,
      next: input.summary.next,
      update: input.available,
    }),
  );
}

async function statusSeller(
  output: StatusOutput,
  json: boolean,
): Promise<
  | {
      sink: StatusOutput;
      identity: NonNullable<Awaited<ReturnType<typeof sellerIdentity>>>;
    }
  | { exit: number }
> {
  let captured = '';
  const sink: StatusOutput = json
    ? {
        ...output,
        stdout: () => undefined,
        stderr: (text) => {
          captured += text;
        },
      }
    : output;
  let refusal: string | undefined;
  const identity = await sellerIdentity(
    homeEnvironmentOf(output),
    sink,
    (code) => {
      refusal = code;
    },
  );
  if (identity) return { sink, identity };
  if (!json) return { exit: EXIT.failure };
  return {
    exit: jsonFailure(
      output,
      failureEntry(refusal),
      captured.trim() || 'no usable seller role in this home',
      EXIT.failure,
      { code: refusal ?? null },
    ),
  };
}

export async function statusCommand(
  options: { online: boolean; json?: boolean },
  output: StatusOutput,
  system: StatusSystem = defaultStatusSystem(),
) {
  const json = options.json === true;
  const found = await statusSeller(output, json);
  if ('exit' in found) return found.exit;
  const { sink, identity } = found;
  const homeEnvironment = homeEnvironmentOf(output);
  const now = system.now();
  // Started first so the request overlaps the local reads.
  const discoveryRead = discoverySettings(output);
  const update = statusUpdate(output, system, discoveryRead);
  const [service, daemon, discovery] = await Promise.all([
    serviceState(system, output.env),
    readDaemonStatus(homeEnvironment),
    discoveryRead,
  ]);
  const status = daemon.kind === 'read' ? daemon.status : undefined;
  const legacy = await legacyService(system);
  const listing = await discoveryLine(
    options.online,
    system,
    discovery,
    status,
    identity.nodeId,
  );
  const receipts = await receiptQueueReport(homeEnvironment, identity.nodeId);
  const activity = await activityReport(homeEnvironment, identity.nodeId, now);
  const usage = await usageReport(homeEnvironment, now);
  const verdict = result(service, status);
  const available = await update;
  const summary = summarizeStatus({
    verdict,
    failure: failureOf(service, status),
    listing,
    owner: identity.owner,
    output,
    discovery,
    available,
  });
  const body = [
    ...statusHeader({
      identity,
      service,
      daemon,
      offers: status?.offers ?? [],
      requests: status?.maxConcurrentRequests,
      listing,
      legacy,
      rentRecovery: await readSellerRentTotals(homeEnvironment),
      output,
    }),
    ...receiptsAndActivity(receipts, activity),
    usage.text,
  ];
  for (const text of body) sink.stdout(text);
  sink.stdout(`Result: ${verdict}\n`);
  for (const text of summary.lines) sink.stdout(text);
  if (json)
    emitStatusJson({
      output,
      legacyService: legacy,
      identity,
      service,
      daemon,
      daemonStatus: status,
      listing,
      online: options.online,
      receipts,
      activity,
      usage,
      result: verdict,
      summary,
      available,
    });
  return verdict === STATUS_RESULTS.RUNNING ? EXIT.ok : EXIT.failure;
}

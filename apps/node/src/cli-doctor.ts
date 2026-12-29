// `gyblos doctor`: prints the seller preflight as one line per check with a static code and a hint, then
// the public NodeId and owner to share for discovery enrollment. Never prints the home location, the RPC
// URL, the relay token or any key material.
import { runMode, type TransportLimits } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import {
  DOCTOR_CHECKS,
  DOCTOR_CODES,
  DOCTOR_STATUS,
  FEE_PAYER_FUNDING,
  type DoctorCheckName,
} from '@gyblos/node/constants';
import { sellerDoctor, type DoctorProbes } from '@gyblos/node/seller-doctor';
import {
  readSellerRentTotals,
  type SellerRentTotals,
} from '@gyblos/payments-upto/seller-rent-state';

import { issueLine, offerCapacity, solAmount, urlOrigin } from './cli-format';
import { codeHint } from './cli-hints';
import { jsonSuccess } from './cli-json';
import { commandsFor, solFunding } from './cli-next';
import { discoverySettings } from './seller-home';

const STATUS_COLUMN = 4;
const CHECK_COLUMN = 10;
const CODE_COLUMN = 34;
const PER_OFFER: readonly DoctorCheckName[] = [
  DOCTOR_CHECKS.ENGINE,
  DOCTOR_CHECKS.CAPACITY,
];

const identityHeading = (
  environment: Readonly<Record<string, string | undefined>>,
) =>
  commandsFor(
    runMode(environment),
    'Seller identity (public; `gyblos seller register` enrolls it in discovery):\n',
  );

function atOnce(requests: number | undefined, individual: boolean) {
  if (individual && requests === undefined)
    return 'per-offer limits above, default 1 answer';
  if (requests === undefined) return '1 answer per offer';
  if (requests === 1) return '1 answer in total';
  if (individual)
    return `${requests} answers in total, subject to per-offer limits`;
  return `${requests} answers in total; set the engine to serve at least ${requests} too (Ollama: OLLAMA_NUM_PARALLEL)`;
}

function perBuyer({
  requestsPerWindow: free,
  paidRequestsPerWindow: paid,
}: Pick<TransportLimits, 'requestsPerWindow' | 'paidRequestsPerWindow'>) {
  return free === paid
    ? `${free}/min per buyer`
    : `${paid}/min per paying buyer, ${free}/min free`;
}

function writeLimits(
  write: (text: string) => void,
  limits: NonNullable<Awaited<ReturnType<typeof sellerDoctor>>['limits']>,
  offers: Awaited<ReturnType<typeof sellerDoctor>>['offers'],
) {
  const { transport, maxFreeBuyers } = limits;
  const individual =
    offers?.some((offer) => offer.maxConcurrentRequests !== undefined) ?? false;
  write('Limits (effective; config.toml [limits] over the defaults):\n');
  write(`  at once     ${atOnce(limits.maxConcurrentRequests, individual)}\n`);
  write(`  connections ${transport.maxConnections} total\n`);
  write(
    `  requests    ${perBuyer(transport)}, ${transport.globalRequestsPerWindow}/min total\n`,
  );
  if (offers) write(`  free buyers ${maxFreeBuyers}/day across all offers\n`);
  write(
    `  long paid   ${limits.longRequests ? 'on' : 'off'} (over 128 output tokens or 64 KiB of input)\n`,
  );
}

function writeListing(
  write: (text: string) => void,
  report: Awaited<ReturnType<typeof sellerDoctor>>,
) {
  if (!report.offers) return;
  write('Listing:\n');
  report.offers.forEach((offer, index) =>
    write(
      `  offer[${index + 1}] ${offer.kind} ${offer.modelId}${offerCapacity(offer.maxConcurrentRequests)}\n`,
    ),
  );
  write(
    `  publish ${report.publication ? urlOrigin(report.publication) : 'off'}\n`,
  );
}

function doctorDocument(
  report: Awaited<ReturnType<typeof sellerDoctor>>,
  options: { env: Readonly<Record<string, string | undefined>> },
  hintNetwork: SolanaNetwork | undefined,
  rentRecovery: SellerRentTotals | undefined,
) {
  return {
    ready: report.checks.every((check) => check.status !== DOCTOR_STATUS.FAIL),
    checks: report.checks.map((check) => ({
      status: check.status,
      check: check.check,
      code: check.code,
      ...(check.offer === undefined ? {} : { offer: check.offer + 1 }),
      hint:
        check.code === DOCTOR_CODES.READY
          ? ''
          : codeHint(check.code, options.env, hintNetwork),
    })),
    configIssues: report.configIssues,
    seller: report.seller ?? null,
    rentRecovery: rentRecovery
      ? {
          lamports: rentRecovery.lamports.toString(),
          channels: rentRecovery.channels,
        }
      : null,
    offers:
      report.offers?.map(
        ({ promotionBudgetUsdMicros: _budget, ...offer }) => offer,
      ) ?? null,
    publication: report.publication ? urlOrigin(report.publication) : null,
    limits: report.limits ?? null,
  };
}

async function doctorNetwork(options: Parameters<typeof discoverySettings>[0]) {
  const settings = await discoverySettings(options);
  const network = settings?.network;
  return { network, hintNetwork: settings?.configured ? network : undefined };
}

export async function doctor(
  options: {
    env: Readonly<Record<string, string | undefined>>;
    cwd: string;
    probes?: DoctorProbes;
    online: boolean;
    json?: boolean;
  },
  output: { stdout: (text: string) => void },
) {
  const report = await sellerDoctor({
    environment: options.env,
    cwd: options.cwd,
    probes: options.probes,
    online: options.online,
  });
  const write = options.json ? () => undefined : output.stdout;
  const { network, hintNetwork } = await doctorNetwork(options);
  const rentRecovery = report.seller
    ? await readSellerRentTotals(options.env)
    : undefined;
  write('Seller doctor (read-only)\n');
  for (const check of report.checks) {
    const shown = check.code === DOCTOR_CODES.READY ? '' : check.code;
    // A per-offer check names its [[offers]] entry, counted from 1 as in the hints.
    const name =
      PER_OFFER.includes(check.check) && check.offer !== undefined
        ? `${check.check}[${check.offer + 1}]`
        : check.check;
    const where =
      check.offer === undefined || name !== check.check
        ? ''
        : `[[offers]] entry ${check.offer + 1}: `;
    const help =
      check.code === DOCTOR_CODES.READY
        ? ''
        : where + codeHint(check.code, options.env, hintNetwork);
    write(
      `  ${check.status.padEnd(STATUS_COLUMN)}  ${name.padEnd(CHECK_COLUMN)} ${shown.padEnd(CODE_COLUMN)}${help}`.trimEnd() +
        '\n',
    );
  }
  for (const issue of report.configIssues) write(`        ${issueLine(issue)}`);
  if (rentRecovery)
    write(
      `  rent recovered  ${solAmount(rentRecovery.lamports)} SOL from ${rentRecovery.channels} channel(s)\n`,
    );
  if (report.seller) {
    write(identityHeading(options.env));
    write(`  nodeId  ${report.seller.nodeId}\n`);
    write(`  owner   ${report.seller.owner}\n`);
    if (report.seller.feePayer)
      write(
        `  fee payer  ${report.seller.feePayer}  (pays channel transactions once an offer has a price; send it about ${FEE_PAYER_FUNDING.suggestedSol} ${solFunding(network).sol} first)\n`,
      );
  }
  writeListing(write, report);
  if (report.limits) writeLimits(write, report.limits, report.offers);
  const failures = report.checks.filter(
    (check) => check.status === DOCTOR_STATUS.FAIL,
  ).length;
  write(
    failures
      ? `Result: NOT READY (${failures} failure(s))\n`
      : 'Result: READY\n',
  );
  if (options.json)
    jsonSuccess(
      output,
      doctorDocument(report, options, hintNetwork, rentRecovery),
    );
  return failures === 0;
}

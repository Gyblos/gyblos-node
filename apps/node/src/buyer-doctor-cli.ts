import {
  buyerDoctorReport,
  type BuyerDoctorReport,
} from '@gyblos/buyer/buyer-doctor';
import { BUYER_DOCTOR_FLAGS } from '@gyblos/buyer/doctor-constants';
import { DOCTOR_STATUS } from '@gyblos/node/constants';

import { CLI_FAILURE_CODES } from './cli-constants';
import { jsonArguments, jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer doctor [--online] [--json]';
const STATUS_WIDTH = 4;
const CHECK_WIDTH = 9;

export function buyerDoctorLines(report: BuyerDoctorReport): string[] {
  const failures = report.checks.filter(
    (item) => item.status === DOCTOR_STATUS.FAIL,
  ).length;
  return [
    'Buyer doctor (read-only; it never pays)',
    ...report.checks.map(
      (item) =>
        `  ${item.status.padEnd(STATUS_WIDTH)}  ${item.check.padEnd(CHECK_WIDTH)}  ${item.message}`,
    ),
    ...(report.online || report.network === null
      ? []
      : [
          'Run `gyblos buyer doctor --online` to also check the RPC network, the wallet balance and the discovery index.',
        ]),
    failures ? `Result: NOT READY (${failures} failure(s))` : 'Result: READY',
  ];
}

export async function main(args: string[]) {
  const { json, args: words } = jsonArguments(args);
  const output = { stdout: (text: string) => process.stdout.write(text) };
  if (words.some((word) => word !== BUYER_DOCTOR_FLAGS.ONLINE)) {
    if (json) {
      process.exitCode = jsonFailure(
        output,
        CLI_FAILURE_CODES.USAGE,
        USAGE,
        EXIT.failure,
      );
      return;
    }
    console.error(USAGE);
    process.exitCode = EXIT.failure;
    return;
  }
  const report = await buyerDoctorReport(process.env, {
    online: words.includes(BUYER_DOCTOR_FLAGS.ONLINE),
  });
  const failed = report.checks.some(
    (item) => item.status === DOCTOR_STATUS.FAIL,
  );
  if (json) jsonSuccess(output, report);
  else for (const line of buyerDoctorLines(report)) console.log(line);
  process.exitCode = failed ? EXIT.failure : EXIT.ok;
}

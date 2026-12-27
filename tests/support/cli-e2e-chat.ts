import { writeFile } from 'node:fs/promises';

import { CHAT_COMMANDS } from '@gyblos/buyer/constants';
import { FILE_MODES } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { usdcToAtomic } from '@gyblos/node/node-config-price';

import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  type CliE2eHost,
  type CliE2ePrice,
} from './cli-e2e-host';
import { cliE2eSellerConfig } from './cli-e2e-setup';
import { CONTRACT_TEXT } from './engine-contract';

export { questionRequests } from './cli-e2e-engine';

type CliE2eSeller = Awaited<ReturnType<CliE2eHost['seller']>>;

export const CHAT_ROOMY_CEILINGS = {
  inputAtomicPerMtok: usdcToAtomic('200').toString(),
  outputAtomicPerMtok: usdcToAtomic('400').toString(),
};
const ANSWER = CONTRACT_TEXT.join('');
const USDC_AMOUNT = String.raw`(\d+(?:\.\d{1,6})?) USDC`;
const APPROVED = new RegExp(
  String.raw`^Approved this question: ${USDC_AMOUNT}; cumulative: (\d+(?:\.\d{1,6})?) of ${USDC_AMOUNT}; settlement pending\.$`,
  'gm',
);
const PROGRESS = /^Preparing payment, phase opening, (\d+) s elapsed\./gm;

export interface ChatApproval {
  approvedAtomic: string;
  cumulativeAtomic: string;
  depositAtomic: string;
}

export function chatAnswerCount(stdout: string): number {
  return stdout.split(ANSWER).length - 1;
}

export function chatApprovals(stdout: string): ChatApproval[] {
  return [...stdout.matchAll(APPROVED)].map((match) => ({
    approvedAtomic: usdcToAtomic(match[1]!).toString(),
    cumulativeAtomic: usdcToAtomic(match[2]!).toString(),
    depositAtomic: usdcToAtomic(match[3]!).toString(),
  }));
}

export function chatProgressSeconds(stderr: string): number[] {
  return [...stderr.matchAll(PROGRESS)].map((match) => Number(match[1]));
}

export function chatQuestions(...questions: string[]): string[] {
  return [...questions, CHAT_COMMANDS.EXIT];
}

export async function repriceSeller(
  host: CliE2eHost,
  seller: CliE2eSeller,
  price: CliE2ePrice,
) {
  await seller.current().stop();
  await writeFile(
    seller.env.GYBLOS_CONFIG!,
    cliE2eSellerConfig(
      SOLANA_NETWORKS.MAINNET,
      host.index.baseUrl,
      seller.engine.base,
      CLI_E2E_OFFERS.PAID,
      price,
    ),
    { mode: FILE_MODES.privateFile },
  );
  await seller.start();
}

import { BUYER_INIT_INPUT } from '@gyblos/buyer/constants';
import { MILLISECONDS_PER_MINUTE } from '@gyblos/config/constants';
import type { SolanaNetwork } from '@gyblos/config/network';
import type { BuyerInitAnswers, BuyerInitPlan } from '@gyblos/node/buyer-init';
import { atomicToUsdc } from '@gyblos/node/node-config';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';

const MINUTES_PER_HOUR = 60;
const EXAMPLE_PRICES = { input: '5', output: '10' } as const;
const isZero = (atomic: string) => atomic === '0';

export function buyerInitSummary(
  answers: BuyerInitAnswers,
  plan: BuyerInitPlan,
) {
  const none = `[${BUYER_INIT_INPUT.EMPTY_LABEL}]`;
  const minutes = plan.session.lifetimeMs / MILLISECONDS_PER_MINUTE;
  const seller = plan.sellers[0]?.nodeId;
  const { maxAtomic, priceCeilings } = plan.request;
  const free = isZero(maxAtomic);
  const maximum = free
    ? '0 USDC (free answers only).'
    : `${answers.maxUsdc} USDC.`;
  const prices =
    free && Object.values(priceCeilings).every(isZero)
      ? ''
      : ` Highest prices accepted: ${answers.inputUsdcPerMtok} input / ${answers.outputUsdcPerMtok} output USDC per million tokens.`;
  return [
    '',
    `Model: ${plan.request.selection.modelId}; reasoning: ${plan.request.reasoning}.`,
    `Variant: ${answers.variant || none}; Quantization: ${answers.quantization || none}.`,
    `Maximum output tokens: ${answers.maxTokens}.`,
    `Maximum spend per answer: ${maximum}${prices}`,
    `If you pay for answers, each payment channel holds up to ${atomicToUsdc(BigInt(plan.session.depositAtomic))} USDC of yours and can be used for up to ${Math.floor(minutes / MINUTES_PER_HOUR)} hours ${minutes % MINUTES_PER_HOUR} minutes; what you do not spend comes back when it is settled.`,
    `Seller: ${seller ?? (plan.discovery.paidAuto ? 'any registered seller within these limits' : 'any registered seller, free answers only')}.`,
    'The buyer checks the identity of every seller in the public registry before using it.',
    '',
  ].join('\n');
}
function countsTokens(modelId: string) {
  try {
    return usesPinnedTokenizer(modelId);
  } catch {
    return false;
  }
}
export function missingPriceLimits(
  {
    request,
    sellers,
    discovery,
  }: {
    request: Pick<BuyerInitPlan['request'], 'priceCeilings'>;
    sellers: readonly unknown[];
    discovery?: Pick<BuyerInitPlan['discovery'], 'paidAuto'>;
  },
  path: string,
) {
  const { inputAtomicPerMtok: input, outputAtomicPerMtok: output } =
    request.priceCeilings;
  const set =
    'set the highest prices you accept, in USDC per million tokens (0 accepts only sellers that charge nothing for that part)';
  const missing = isZero(input) || isZero(output);
  if (sellers.length)
    return missing
      ? `${set}: edit input_usdc_per_mtok and output_usdc_per_mtok in ${JSON.stringify(path)}.`
      : undefined;
  return missing || !discovery?.paidAuto
    ? `${set}, for example: \`gyblos buyer auto ${isZero(input) ? EXAMPLE_PRICES.input : atomicToUsdc(BigInt(input))} ${isZero(output) ? EXAMPLE_PRICES.output : atomicToUsdc(BigInt(output))}\`.`
    : undefined;
}
export function missingMaxSpend(maxAtomic: string): string | undefined {
  return isZero(maxAtomic)
    ? 'Set the most one answer may cost, for example 0.10 USDC: `gyblos buyer max 0.10`.'
    : undefined;
}

export function capitalizedFirst(text: string): string {
  return text === '' ? text : `${text[0]!.toUpperCase()}${text.slice(1)}`;
}

export function buyerInitClosing(
  plan: BuyerInitPlan,
  network: SolanaNetwork,
  path: string,
) {
  const steps = [
    `Send USDC on Solana ${network} to the wallet that \`gyblos buyer balance\` shows. You need no SOL to pay: the seller pays the network fees.`,
  ];
  const { modelId } = plan.request.selection;
  if (countsTokens(modelId))
    steps.push(
      `Download the public file that lets the buyer count the tokens it pays for in answers from ${modelId}: \`gyblos buyer setup\`.`,
    );
  const maxSpend = missingMaxSpend(plan.request.maxAtomic);
  if (maxSpend) steps.push(maxSpend);
  const prices = missingPriceLimits(plan, path);
  if (prices) steps.push(capitalizedFirst(prices));
  return [
    'Buyer settings saved privately.',
    ...(plan.sellers.length
      ? [
          `If your seller uses a relay that is not from Gyblos, set relay_url of that seller in ${JSON.stringify(path)} and add the relay to GYBLOS_RELAYS before you start the buyer.`,
        ]
      : []),
    'Free answers need no money. To also pay for answers:',
    ...steps.map((step, index) => `  ${index + 1}. ${step}`),
    'Next: run `gyblos buyer login` to sign in with GitHub, then `gyblos buyer chat`.',
    '',
  ].join('\n');
}

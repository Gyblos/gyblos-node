import { BUYER_INIT_INPUT } from '@gyblos/buyer/constants';
import { MILLISECONDS_PER_MINUTE } from '@gyblos/config/constants';
import type { SolanaNetwork } from '@gyblos/config/network';
import type { buildBuyerInit, BuyerInitAnswers } from '@gyblos/node/buyer-init';
import { atomicToUsdc } from '@gyblos/node/node-config';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';

const MINUTES_PER_HOUR = 60;
type BuyerInitPlan = ReturnType<typeof buildBuyerInit>;
export function buyerInitSummary(
  answers: BuyerInitAnswers,
  plan: BuyerInitPlan,
) {
  const none = `[${BUYER_INIT_INPUT.EMPTY_LABEL}]`;
  const minutes = plan.session.lifetimeMs / MILLISECONDS_PER_MINUTE;
  const seller = plan.sellers[0]?.nodeId;
  return [
    '',
    `Model: ${plan.request.selection.modelId}; reasoning: ${plan.request.reasoning}.`,
    `Variant: ${answers.variant || none}; Quantization: ${answers.quantization || none}.`,
    `Maximum output tokens: ${answers.maxTokens}.`,
    plan.request.maxAtomic === '0'
      ? 'Maximum spend per answer: 0 USDC (free answers only).'
      : `Maximum spend per answer: ${answers.maxUsdc} USDC. Highest prices accepted: ${answers.inputUsdcPerMtok} input / ${answers.outputUsdcPerMtok} output USDC per million tokens.`,
    `If you pay for answers, each payment channel holds ${atomicToUsdc(BigInt(plan.session.depositAtomic))} USDC of yours for up to ${Math.floor(minutes / MINUTES_PER_HOUR)} hours ${minutes % MINUTES_PER_HOUR} minutes.`,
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
  if (plan.request.maxAtomic === '0')
    steps.push(
      'Set the most one answer may cost, for example 0.10 USDC: `gyblos buyer max 0.10`.',
    );
  const { inputAtomicPerMtok: input, outputAtomicPerMtok: output } =
    plan.request.priceCeilings;
  if (plan.sellers.length && input === '0' && output === '0')
    steps.push(
      `Set the highest prices you accept, in USDC per million tokens: edit input_usdc_per_mtok and output_usdc_per_mtok in ${JSON.stringify(path)}.`,
    );
  if (!plan.sellers.length && !plan.discovery.paidAuto)
    steps.push(
      'Set the highest input and output prices you accept, in USDC per million tokens, for example: `gyblos buyer auto 5 10`.',
    );
  return [
    'Buyer settings saved privately.',
    ...(plan.sellers.length
      ? [
          'If your seller uses a relay that is not from Gyblos, set GYBLOS_RELAYS to it before you start the buyer.',
        ]
      : []),
    'Free answers need no money. To also pay for answers:',
    ...steps.map((step, index) => `  ${index + 1}. ${step}`),
    'Next: run `gyblos buyer login` to sign in with GitHub, then `gyblos buyer chat`.',
    '',
  ].join('\n');
}

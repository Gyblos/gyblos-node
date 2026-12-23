import { chatQuestions } from './cli-e2e-chat';
import type { CliE2eHost } from './cli-e2e-host';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

export const PINNED_TEXTS = {
  price:
    'This seller charges more than your price limits. Raise them with `gyblos buyer auto <max input> <max output>` (USDC per million tokens) and restart the buyer, or choose another seller with `gyblos buyer sellers`.',
  configuredPrice:
    'This seller charges more than your price limits. Raise `price_ceilings` in `config.toml` and restart the buyer.',
  maximum:
    'Your maximum per answer is too low for this seller. Raise it, for example with `gyblos buyer max 0.10`, and restart the buyer.',
  model:
    'This seller does not serve this model. Find one that does with `gyblos buyer sellers --model <model id>`, then start again with `--seller <NodeId>`.',
  unknown:
    'No seller with this NodeId was found. Copy the full NodeId from `gyblos buyer sellers` and start again with `--seller <NodeId>`.',
  offline:
    'This seller is not answering right now. Try again later, or choose another with `gyblos buyer sellers`.',
} as const;

export const FEE_PAYER_REFUSAL =
  'The seller refused to open a payment channel: it says that its fee payer cannot pay the network rent. Your question was not sent. Choose another seller, or ask the seller to add SOL to its fee payer. The buyer checks the deposit on chain before it pays this seller again.';

export async function chatRefusal(buyer: Buyer, nodeId: string) {
  const chat = await buyer.run(
    ['buyer', 'chat', '--seller', nodeId],
    chatQuestions('synthetic question to a seller that cannot answer'),
  );
  return chat.stdout + chat.stderr;
}

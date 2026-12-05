import { PROBE_SCREEN, PROBE_SIGNALS } from './constants';
import { PUBLISHED_PROBES } from './probe-pool';
import { category, type ProbeProfile } from './probe-profile';
import { prepareProbes } from './probe-selection';
import { sellerFailure, type VerifiedSeller } from './verify';

export const inconclusive = (queries: number, probes: number[]) => ({
  signal: PROBE_SIGNALS.INCONCLUSIVE,
  queries,
  probes,
});

export function screenPanel(
  profiles: ProbeProfile[],
  selection: VerifiedSeller['selection'],
  limit: number = PROBE_SCREEN.queries,
) {
  const { modelId, variant, quantization } = selection;
  const panel = prepareProbes(profiles, modelId, limit);
  const eligible =
    variant === null &&
    panel.target.some(
      ({ profile }) =>
        !profile.thinking &&
        profile.quantization === quantization?.toLowerCase(),
    ) &&
    panel.siblings.some(({ profile }) => !profile.thinking);
  return { ...panel, probes: eligible ? panel.probes : [] };
}

export async function askProbe(
  seller: VerifiedSeller,
  index: number,
  outputTokens: (text: string) => number,
  query: number,
) {
  let text: string;
  try {
    text = await seller.ask(
      PUBLISHED_PROBES[index]!,
      PROBE_SCREEN.maxTokens,
      true,
    );
  } catch (error) {
    const { phase, code } = sellerFailure(query, error);
    return { failure: { phase, code } };
  }
  const value = category(text);
  return {
    answer:
      value && outputTokens(text) <= PROBE_SCREEN.maxTokens ? value : null,
  };
}

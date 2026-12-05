import { isJsonFields } from '@gyblos/core/engine-provider';

import {
  usage,
  validateReferenceEndpoint,
  type parseArguments,
} from './arguments';
import {
  MODEL_VERIFIER,
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
  PROBE_DIAGNOSTICS,
  PROBE_SCREEN,
} from './constants';
import { observeProbe } from './probe-diagnostics';
import { readVerifierJson } from './probe-input';
import {
  collectProbeProfile,
  isRound,
  openProbeReference,
  parseReferenceRounds,
  poolIndices,
  validTemperature,
  type ProbeProfile,
} from './probe-profile';
import { checkIdentities, prepareProbes } from './probe-selection';
import { catalogModelId } from './reference';

const invalid = () =>
  new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);

function panelSize(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= PROBE_SCREEN.maxProfiles
  );
}

function checkPanel(profiles: ProbeProfile[], modelId: string) {
  if (
    !profiles.some((p) => p.modelId === modelId && !p.thinking) ||
    !profiles.some((p) => p.modelId !== modelId && !p.thinking)
  )
    throw invalid();
  checkIdentities(profiles);
}

async function collectProbePanel(
  value: unknown,
  modelId: string,
  base: string,
  allowRemote: boolean,
) {
  if (!panelSize(value)) throw invalid();
  const specs = value.map((item) => {
    if (
      !isJsonFields(item) ||
      typeof item.modelId !== 'string' ||
      !validTemperature(item.temperature) ||
      (item.tag !== undefined && typeof item.tag !== 'string') ||
      (item.thinking !== undefined && typeof item.thinking !== 'boolean') ||
      (item.ollama !== undefined && typeof item.ollama !== 'string')
    )
      throw invalid();
    const origin = item.ollama ?? base;
    validateReferenceEndpoint(origin, allowRemote);
    return {
      modelId: catalogModelId(item.modelId),
      temperature: item.temperature,
      tag: item.tag,
      thinking: item.thinking ?? false,
      origin,
    };
  });
  const refs = await Promise.all(
    specs.map((spec) =>
      openProbeReference(
        spec.origin,
        spec.modelId,
        spec.tag,
        spec.thinking,
        spec.temperature,
      ),
    ),
  );
  const profiles: ProbeProfile[] = refs.map((reference) => ({
    ...reference.metadata,
    rounds: [],
  }));
  checkPanel(profiles, modelId);
  for (const [i, ref] of refs.entries())
    profiles[i]!.rounds = await ref.sample(poolIndices, PROBE_SCREEN.fitRounds);
  const { probes } = prepareProbes(profiles, modelId);
  for (const [i, ref] of refs.entries()) {
    await ref.verify();
    if (!probes.length) continue;
    profiles[i]!.rounds.push(
      ...(await ref.sample(probes, PROBE_SCREEN.calibrationRounds)),
    );
    await ref.verify();
  }
  return { modelId, probes, profiles };
}

export function parseProbePanel(
  value: unknown,
  modelId: string,
): ProbeProfile[] {
  if (
    !isJsonFields(value) ||
    value.modelId !== modelId ||
    !panelSize(value.profiles) ||
    !Array.isArray(value.probes)
  )
    throw invalid();
  const probes = value.probes.filter(
    (i: unknown): i is number =>
      typeof i === 'number' && Number.isInteger(i) && poolIndices.includes(i),
  );
  if (
    probes.length !== value.probes.length ||
    probes.length > PROBE_SCREEN.queries ||
    new Set(probes).size !== probes.length
  )
    throw invalid();
  const rounds =
    PROBE_SCREEN.fitRounds +
    (probes.length ? PROBE_SCREEN.calibrationRounds : 0);
  const profiles = value.profiles.map((item) => {
    if (
      !isJsonFields(item) ||
      !Array.isArray(item.rounds) ||
      item.rounds.length !== rounds
    )
      throw invalid();
    const data = item.rounds.map((row: unknown, index: number) => {
      if (index < PROBE_SCREEN.fitRounds) return row;
      if (!isRound(row, probes.length)) throw invalid();
      return poolIndices.map((i) => row[probes.indexOf(i)] ?? null);
    });
    return parseReferenceRounds(
      { ...item, rounds: data },
      PROBE_SCREEN.fitRounds,
    );
  });
  checkPanel(profiles, modelId);
  const { probes: selected } = prepareProbes(profiles, modelId);
  if (
    selected.length !== probes.length ||
    selected.some((i, pos) => i !== probes[pos])
  )
    throw invalid();
  return profiles;
}

export async function calibrate(
  values: ReturnType<typeof parseArguments>['values'],
) {
  if (!values.model || values.seller !== undefined || values.out !== undefined)
    throw usage();
  const model = catalogModelId(values.model);
  const base = values.ollama ?? MODEL_VERIFIER.defaultOllamaUrl;
  const remote = values['allow-remote-ollama'] === true;
  validateReferenceEndpoint(base, remote);
  const path = values.references;
  if (path !== undefined) {
    if (
      !path ||
      values.temperature !== undefined ||
      values.tag !== undefined ||
      values.thinking !== undefined
    )
      throw usage();
    const specs = await observeProbe(PROBE_DIAGNOSTICS.phases.read, () =>
      readVerifierJson(path, MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE),
    );
    return observeProbe(PROBE_DIAGNOSTICS.phases.sample, () =>
      collectProbePanel(specs, model, base, remote),
    );
  }
  if (!values.temperature?.trim()) throw usage();
  return observeProbe(PROBE_DIAGNOSTICS.phases.sample, () =>
    collectProbeProfile(
      base,
      model,
      values.tag,
      values.thinking ?? false,
      Number(values.temperature),
    ),
  );
}

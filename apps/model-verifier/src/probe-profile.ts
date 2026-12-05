import { createHash } from 'node:crypto';

import { ROUTES } from '@gyblos/config';
import { isJsonFields } from '@gyblos/core/engine-provider';
import {
  FREE_CONTEXT_TOKENS,
  GENERATION,
} from '@gyblos/engine-ollama/constants';
import { renderChat } from '@gyblos/engine-ollama/model';
import { canonicalJson } from '@gyblos/protocol';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import {
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
  PROBE_SCREEN,
} from './constants';
import { PUBLISHED_PROBES } from './probe-pool';
import { callReference, catalogModelId, referenceTag } from './reference';

export interface ProbeProfile {
  poolDigest: string;
  modelId: string;
  tag: string;
  digest: string;
  quantization: string;
  thinking: boolean;
  temperature: number;
  rounds: (string | null)[][];
}

export const probePoolDigest = () =>
  createHash('sha256')
    .update(
      canonicalJson({
        version: PROBE_SCREEN.version,
        prompts: PUBLISHED_PROBES,
      }),
    )
    .digest('hex');
const totalRounds = PROBE_SCREEN.fitRounds + PROBE_SCREEN.calibrationRounds;
const label = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const tagLabel = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const sha = /^[0-9a-f]{64}$/;
const invalid = () =>
  new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
const unavailable = () =>
  new ModelVerifierError(MODEL_VERIFIER_CODES.REFERENCE_UNAVAILABLE);

export function category(answer: string): string | null {
  if (answer.length > PROBE_SCREEN.answerChars || /[\r\n]/u.test(answer.trim()))
    return null;
  const word = answer
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[.!?]$/u, '')
    .trimEnd();
  if (word.length > PROBE_SCREEN.answerChars) return null;
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N}'’&-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}'’&-]*){0,2}$/u.test(
    word,
  )
    ? word
    : null;
}

export function isRound(
  value: unknown,
  width: number,
): value is (string | null)[] {
  return (
    Array.isArray(value) &&
    value.length === width &&
    value.every(
      (answer: unknown) =>
        answer === null ||
        (typeof answer === 'string' && category(answer) === answer),
    )
  );
}

export function validTemperature(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= PROBE_SCREEN.maxTemperature
  );
}

function checkTag(modelId: string, tag: string, quantization: string) {
  const alias = referenceTag(modelId).toLowerCase();
  const stem = alias.replace(/-q[0-9][a-z0-9_]*$/u, '');
  if (
    tag.toLowerCase() !== alias &&
    tag.toLowerCase() !== stem + '-' + quantization
  )
    throw invalid();
}

export function parseProbeProfile(value: unknown): ProbeProfile {
  return parseReferenceRounds(
    value,
    PROBE_SCREEN.fitRounds + PROBE_SCREEN.minimumCalibration,
  );
}

export function parseReferenceRounds(
  value: unknown,
  minimum: number,
): ProbeProfile {
  if (
    !isJsonFields(value) ||
    value.poolDigest !== probePoolDigest() ||
    typeof value.modelId !== 'string' ||
    typeof value.digest !== 'string' ||
    !sha.test(value.digest) ||
    typeof value.tag !== 'string' ||
    !tagLabel.test(value.tag) ||
    typeof value.quantization !== 'string' ||
    !label.test(value.quantization) ||
    typeof value.thinking !== 'boolean' ||
    !validTemperature(value.temperature) ||
    !Array.isArray(value.rounds) ||
    value.rounds.length < minimum ||
    value.rounds.length > totalRounds ||
    !value.rounds.every((row: unknown): row is (string | null)[] =>
      isRound(row, PUBLISHED_PROBES.length),
    )
  )
    throw invalid();
  if (catalogModelId(value.modelId) !== value.modelId) throw invalid();
  checkTag(value.modelId, value.tag, value.quantization);
  return {
    poolDigest: value.poolDigest,
    modelId: value.modelId,
    tag: value.tag,
    digest: value.digest,
    quantization: value.quantization,
    thinking: value.thinking,
    temperature: value.temperature,
    rounds: value.rounds,
  };
}

async function deployment(url: URL, tag: string) {
  const tags = await callReference(fetch, url);
  const model = Array.isArray(tags.models)
    ? tags.models.find(
        (entry: unknown) => isJsonFields(entry) && entry.name === tag,
      )
    : undefined;
  if (
    !isJsonFields(model) ||
    typeof model.digest !== 'string' ||
    !sha.test(model.digest) ||
    !isJsonFields(model.details) ||
    typeof model.details.quantization_level !== 'string'
  )
    throw unavailable();
  const quantization = model.details.quantization_level.toLowerCase();
  if (!label.test(quantization)) throw unavailable();
  return { digest: model.digest, quantization };
}

function rawAnswer(reply: Record<string, unknown>) {
  if (
    typeof reply.response !== 'string' ||
    (reply.thinking !== undefined && reply.thinking !== '')
  )
    throw unavailable();
  return reply.response;
}

function chatAnswer(reply: Record<string, unknown>, thinking: boolean) {
  const message = reply.message;
  if (
    !isJsonFields(message) ||
    message.role !== FREE_CHAT_ROLES.ASSISTANT ||
    typeof message.content !== 'string' ||
    (message.thinking !== undefined && typeof message.thinking !== 'string') ||
    thinking !== Boolean(message.thinking?.trim())
  )
    throw unavailable();
  return message.content;
}

export async function openProbeReference(
  base: string,
  model: string,
  override: string | undefined,
  thinking: boolean,
  temperature: number,
) {
  const modelId = catalogModelId(model);
  const tag = override ?? referenceTag(modelId);
  if (!tagLabel.test(tag) || !validTemperature(temperature))
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.USAGE);
  const tags = new URL(ROUTES.ollamaTags, base);
  const reference = await deployment(tags, tag);
  checkTag(modelId, tag, reference.quantization);
  const deterministic = !thinking && temperature === GENERATION.temperature;
  const url = new URL(
    deterministic ? ROUTES.ollamaGenerate : ROUTES.ollamaChat,
    base,
  );
  async function sample(probes: readonly number[], count: number) {
    const rounds: ProbeProfile['rounds'] = [];
    for (let i = 0; i < count; i++) {
      const row: (string | null)[] = [];
      for (const index of probes) {
        const content = PUBLISHED_PROBES[index]!;
        const body = deterministic
          ? {
              model: tag,
              prompt: renderChat(content),
              raw: true,
              stream: false,
              options: {
                temperature,
                seed: GENERATION.seed,
                num_ctx: FREE_CONTEXT_TOKENS,
                num_predict: PROBE_SCREEN.maxTokens,
              },
            }
          : {
              model: tag,
              messages: [{ role: FREE_CHAT_ROLES.USER, content }],
              stream: false,
              think: thinking,
              options: {
                temperature,
                num_predict: thinking
                  ? PROBE_SCREEN.thinkingTokens
                  : PROBE_SCREEN.maxTokens,
              },
            };
        const reply = await callReference(fetch, url, body);
        if (reply.model !== tag || reply.done !== true) throw unavailable();
        const answer = deterministic
          ? rawAnswer(reply)
          : chatAnswer(reply, thinking);
        row.push(
          reply.done_reason === ENGINE_DONE_REASONS.STOP
            ? category(answer)
            : null,
        );
      }
      rounds.push(row);
    }
    return rounds;
  }
  async function verify() {
    if ((await deployment(tags, tag)).digest !== reference.digest)
      throw new ModelVerifierError(MODEL_VERIFIER_CODES.REFERENCE_CHANGED);
  }
  const metadata = {
    poolDigest: probePoolDigest(),
    modelId,
    tag,
    ...reference,
    thinking,
    temperature,
  };
  return { metadata, sample, verify };
}

export const poolIndices = PUBLISHED_PROBES.map((_, index) => index);

export async function collectProbeProfile(
  base: string,
  model: string,
  override: string | undefined,
  thinking: boolean,
  temperature: number,
) {
  const reference = await openProbeReference(
    base,
    model,
    override,
    thinking,
    temperature,
  );
  const rounds = await reference.sample(poolIndices, totalRounds);
  await reference.verify();
  return { ...reference.metadata, rounds };
}

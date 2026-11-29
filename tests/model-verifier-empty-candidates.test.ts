import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CHALLENGE_SET } from '@gyblos/model-verifier/challenge-set';
import {
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
} from '@gyblos/model-verifier/constants';
import { loadVerifierKey } from '@gyblos/model-verifier/key';
import type { ReferenceModel } from '@gyblos/model-verifier/reference';
import { runVerification } from '@gyblos/model-verifier/verify';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import { MODEL_VERIFICATION_VERDICTS } from '@gyblos/protocol/model-verification';

const DIGEST = 'cd'.repeat(32);

async function runReferenceVerification(
  home: string,
  reference: ReferenceModel,
) {
  const previousHome = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  try {
    const key = await loadVerifierKey(join(home, 'verifier.key'), true);
    return await runVerification({
      target: {
        owner: key.address,
        nodeId: 'ab'.repeat(32),
        relayUrl: null,
        directAddresses: [],
      },
      seller: {
        selection: {
          modelId: MODEL_IDS.QWEN3_1_7B,
          variant: null,
          quantization: null,
        },
        ask: async () => Array.from({ length: 40 }, () => 'word').join(' '),
      },
      reference,
      set: CHALLENGE_SET,
      key,
      now: () => 1_800_000_000_000,
      outputTokens: (text) => text.length,
    });
  } finally {
    if (previousHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previousHome;
  }
}

void test('an empty reference alternative below a matching candidate does not reject the point', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-verifier-ref-'));
  try {
    const { signed } = await runReferenceVerification(home, {
      tag: 'qwen3:1.7b',
      digest: DIGEST,
      candidates: async () => [
        { token: ' word', logprob: -0.1 },
        { token: '', logprob: -0.2 },
        { token: ' unlikely', logprob: -0.3 },
      ],
      confirm: async () => {},
    });
    assert.equal(signed.result.verdict, MODEL_VERIFICATION_VERDICTS.PASS);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('an empty reference alternative cannot change a point already matched above the floor', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-verifier-ref-'));
  try {
    const { signed } = await runReferenceVerification(home, {
      tag: 'qwen3:1.7b',
      digest: DIGEST,
      candidates: async () => [
        { token: '', logprob: -0.05 },
        { token: ' word', logprob: -0.1 },
        { token: ' unlikely', logprob: -0.3 },
      ],
      confirm: async () => {},
    });
    assert.equal(signed.result.verdict, MODEL_VERIFICATION_VERDICTS.PASS);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('an empty reference alternative can change a point matched only below the floor', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-verifier-ref-'));
  try {
    await assert.rejects(
      runReferenceVerification(home, {
        tag: 'qwen3:1.7b',
        digest: DIGEST,
        candidates: async () => [
          { token: '', logprob: -0.05 },
          { token: ' word', logprob: -20 },
          { token: ' unlikely', logprob: -0.3 },
        ],
        confirm: async () => {},
      }),
      (error: unknown) =>
        error instanceof ModelVerifierError &&
        error.code === MODEL_VERIFIER_CODES.REFERENCE_UNAVAILABLE,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

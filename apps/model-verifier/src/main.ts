import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { modelVerifierLayout } from '@gyblos/config/home-model-verifier';
import {
  verifyModelVerification,
  type SignedModelVerification,
} from '@gyblos/protocol/model-verification';
import { isMain } from '@gyblos/runtime';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import { withDiagnosticCleanup } from '@gyblos/runtime/diagnostic-cleanup';
import {
  createDiagnostics,
  diagnosticCause,
} from '@gyblos/runtime/diagnostics';

import { parseArguments, usage, validateReferenceEndpoint } from './arguments';
import { CHALLENGE_SET, challengeSetDigest } from './challenge-set';
import {
  MODEL_VERIFIER,
  MODEL_VERIFIER_CODES,
  MODEL_VERIFIER_COMMANDS,
  MODEL_VERIFIER_OUTPUT_DIAGNOSTICS,
  ModelVerifierError,
  PROBE_DIAGNOSTICS,
  PROBE_METHODS,
  PROBE_SCREEN,
  SECRET_BYTES,
} from './constants';
import { loadVerifierKey } from './key';
import { observeProbe, probeDiagnostics } from './probe-diagnostics';
import {
  readPanelJson,
  readProbeProfile,
  readVerifierJson,
} from './probe-input';
import { calibrate, parseProbePanel } from './probe-panel';
import { reviewMixture, screenProbes } from './probes';
import { catalogModelId, openReference } from './reference';
import type { SellerTarget } from './seller';
import {
  runVerification,
  type VerificationOutput,
  type VerifiedSeller,
} from './verify';

function summary(signed: SignedModelVerification) {
  const { result } = signed;
  return {
    ok: true,
    verdict: result.verdict,
    verifier: result.verifier,
    nodeId: result.seller.nodeId,
    model: result.selection.modelId,
    challengeSet: `${result.challengeSet.id}@${result.challengeSet.version}`,
    checks: result.evidence.checks,
    deviations: result.evidence.deviations,
    deviantAnswers: result.evidence.deviantAnswers,
    failAt: result.evidence.failAt,
  };
}

function withoutTrailingCurrentDirectory(path: string) {
  let result = path;
  while (basename(result) === '.') {
    const parent = dirname(result);
    if (parent === result) return result;
    result = parent;
  }
  return result;
}

async function pathExists(path: string) {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
}

async function rejectExistingOutput(out: string) {
  const output = withoutTrailingCurrentDirectory(out);
  const parent = await realpath(dirname(output)).then(
    (value) => value,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    },
  );
  if (parent === null) return;
  if (await pathExists(join(parent, basename(output))))
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.OUTPUT_EXISTS);
}

async function publishOutput(
  out: string,
  { signed, answers, unscored }: VerificationOutput,
) {
  const output = withoutTrailingCurrentDirectory(out);
  const parentPath = dirname(output);
  await mkdir(parentPath, {
    recursive: true,
    mode: MODEL_VERIFIER.directoryMode,
  });
  const parent = await realpath(parentPath);
  const destination = join(parent, basename(output));
  const staging = await mkdtemp(join(parent, MODEL_VERIFIER.stagingPrefix));
  const diagnostics = createDiagnostics({
    ...MODEL_VERIFIER_OUTPUT_DIAGNOSTICS,
    phases: Object.values(MODEL_VERIFIER_OUTPUT_DIAGNOSTICS.phases),
    codes: [MODEL_VERIFIER_CODES.OUTPUT_CLEANUP_FAILED],
    sink: (record) => console.error(JSON.stringify(record)),
  }).start();
  let published = false;
  await withDiagnosticCleanup(
    async () => {
      const options = { flag: 'wx', mode: MODEL_VERIFIER.privateFileMode };
      await writeFile(
        join(staging, MODEL_VERIFIER.resultFile),
        `${JSON.stringify(signed, null, 2)}\n`,
        options,
      );
      await writeFile(
        join(staging, MODEL_VERIFIER.evidenceFile),
        `${JSON.stringify({ challengeSet: CHALLENGE_SET, answers, unscored }, null, 2)}\n`,
        options,
      );
      if (await pathExists(destination))
        throw new ModelVerifierError(MODEL_VERIFIER_CODES.OUTPUT_EXISTS);
      try {
        await rename(staging, destination);
      } catch (error) {
        const occupied = await lstat(destination).then(
          () => true,
          () => false,
        );
        if (occupied)
          throw new ModelVerifierError(MODEL_VERIFIER_CODES.OUTPUT_EXISTS);
        throw error;
      }
      published = true;
    },
    async () => {
      if (!published) await rm(staging, { recursive: true, force: true });
    },
    (error) =>
      diagnostics.report({
        phase: MODEL_VERIFIER_OUTPUT_DIAGNOSTICS.phases.cleanup,
        code: MODEL_VERIFIER_CODES.OUTPUT_CLEANUP_FAILED,
        cause: diagnosticCause(error),
        outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
      }),
  );
}

async function verify(values: {
  seller?: string;
  model?: string;
  ollama?: string;
  'allow-remote-ollama'?: boolean;
  out?: string;
}) {
  if (!values.seller || !values.model || values.out === '') throw usage();
  const ollama = values.ollama ?? MODEL_VERIFIER.defaultOllamaUrl;
  validateReferenceEndpoint(ollama, values['allow-remote-ollama'] === true);
  const { parseSellerTarget } = await import('./seller');
  const modelId = catalogModelId(values.model);
  const target = parseSellerTarget(
    await readVerifierJson(values.seller, MODEL_VERIFIER_CODES.INVALID_SELLER),
  );
  if (values.out) await rejectExistingOutput(values.out);
  const { outputTokenCounter } = await import('./tokenizer');
  const outputTokens = await outputTokenCounter(process.env);
  const paths = modelVerifierLayout(process.env);
  const key = await loadVerifierKey(paths.key, true);
  const reference = await openReference(ollama, values.model);
  return withSeller(target, modelId, async (seller) => {
    const outcome = await runVerification({
      target,
      seller,
      reference,
      set: CHALLENGE_SET,
      key,
      now: Date.now,
      outputTokens,
      onAnswer: (index, failure) =>
        console.error(
          JSON.stringify({
            challenge: index + 1,
            answered: failure === undefined,
            ...(failure ? { code: failure } : {}),
          }),
        ),
    });
    const out =
      values.out ??
      join(paths.results, `${outcome.signed.result.issuedAt}-${target.nodeId}`);
    await publishOutput(out, outcome);
    return { ...summary(outcome.signed), out };
  });
}

async function withSeller<R>(
  target: SellerTarget,
  modelId: string,
  run: (seller: VerifiedSeller) => Promise<R>,
) {
  const { openSeller } = await import('./seller');
  const { bindEndpoint } = await import('@gyblos/transport-iroh/endpoint');
  const endpoint = await bindEndpoint([...randomBytes(SECRET_BYTES)], {
    http: false,
  });
  const diagnostic = probeDiagnostics();
  const cleanup =
    (
      phase:
        | typeof PROBE_DIAGNOSTICS.phases.sellerClose
        | typeof PROBE_DIAGNOSTICS.phases.endpointClose,
    ) =>
    (error: unknown) =>
      diagnostic.report({
        phase,
        code: MODEL_VERIFIER_CODES.CONNECTION_CLEANUP_FAILED,
        cause: diagnosticCause(error),
        outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
      });
  return withDiagnosticCleanup(
    async () => {
      const seller = await openSeller(endpoint, target, modelId);
      return withDiagnosticCleanup(
        () => run(seller),
        () => seller.close(),
        cleanup(PROBE_DIAGNOSTICS.phases.sellerClose),
      );
    },
    () => endpoint.close(),
    cleanup(PROBE_DIAGNOSTICS.phases.endpointClose),
  );
}

async function screen(
  mixture: boolean,
  values: ReturnType<typeof parseArguments>['values'],
) {
  if (!values.model || !values.seller) throw usage();
  const method = values.method ?? PROBE_METHODS.NATIVE;
  if (
    method !== PROBE_METHODS.NATIVE &&
    method !== PROBE_METHODS.EMPIRICAL_BAYES
  )
    throw usage();
  const modelId = catalogModelId(values.model);
  const files = values.profile ?? [];
  const panel = values.panel;
  if (
    panel !== undefined
      ? !panel || files.length > 0
      : files.length < 2 || files.length > PROBE_SCREEN.maxProfiles
  )
    throw usage();
  const profiles = await observeProbe(
    PROBE_DIAGNOSTICS.phases.read,
    async () =>
      panel
        ? parseProbePanel(await readPanelJson(panel), modelId)
        : Promise.all(files.map((path) => readProbeProfile(path))),
  );
  const { parseSellerTarget } = await import('./seller');
  const target = parseSellerTarget(
    await readVerifierJson(values.seller, MODEL_VERIFIER_CODES.INVALID_SELLER),
  );
  const { outputTokenCounter } = await import('./tokenizer');
  const outputTokens = await outputTokenCounter(process.env);
  return withSeller(target, modelId, async (seller) => {
    const result = { ok: true, selection: seller.selection };
    if (mixture)
      return {
        ...result,
        method: MODEL_VERIFIER_COMMANDS.MIXTURE_REVIEW,
        ...(await reviewMixture(profiles, seller, outputTokens)),
      };
    const screen = await screenProbes(profiles, seller, outputTokens, method);
    return method === PROBE_METHODS.NATIVE
      ? { ...result, ...screen }
      : { ...result, method, ...screen };
  });
}

function publishedRule({ result }: SignedModelVerification) {
  const { rule, prompts } = CHALLENGE_SET;
  const { challengeSet, evidence } = result;
  return (
    challengeSet.id === CHALLENGE_SET.id &&
    challengeSet.version === CHALLENGE_SET.version &&
    challengeSet.digest === challengeSetDigest(CHALLENGE_SET) &&
    evidence.prompts === prompts.length &&
    evidence.checks <= evidence.answers * rule.checksPerAnswer &&
    evidence.deviations <= evidence.deviantAnswers * rule.checksPerAnswer &&
    evidence.minimumChecks === rule.minimumChecks &&
    evidence.honestRatePpm === rule.honestRatePpm &&
    evidence.falsePositivePpm === rule.falsePositivePpm
  );
}

async function check(path: string | undefined) {
  if (!path) throw usage();
  let signed: SignedModelVerification;
  try {
    signed = await verifyModelVerification(
      await readVerifierJson(path, MODEL_VERIFIER_CODES.INVALID_RESULT),
    );
  } catch {
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_RESULT);
  }
  if (!publishedRule(signed))
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_RESULT);
  return summary(signed);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    const { positionals, values } = parseArguments(argv);
    const [command, file] = positionals;
    if (
      positionals.length > (command === MODEL_VERIFIER_COMMANDS.CHECK ? 2 : 1)
    )
      throw usage();
    let output: object;
    const mixture = command === MODEL_VERIFIER_COMMANDS.MIXTURE_REVIEW;
    if (
      ((values.profile || values.panel !== undefined) &&
        command !== MODEL_VERIFIER_COMMANDS.SCREEN &&
        !mixture) ||
      (values.method !== undefined &&
        command !== MODEL_VERIFIER_COMMANDS.SCREEN) ||
      (values.references !== undefined &&
        command !== MODEL_VERIFIER_COMMANDS.CALIBRATE_PROBES) ||
      ((values.tag !== undefined ||
        values.thinking !== undefined ||
        values.temperature !== undefined) &&
        command !== MODEL_VERIFIER_COMMANDS.CALIBRATE_PROBES)
    )
      throw usage();
    if (command === MODEL_VERIFIER_COMMANDS.CALIBRATE_PROBES) {
      output = await calibrate(values);
    } else if (command === MODEL_VERIFIER_COMMANDS.SCREEN || mixture) {
      if (
        values.out !== undefined ||
        values.ollama !== undefined ||
        values['allow-remote-ollama'] !== undefined
      )
        throw usage();
      output = await screen(mixture, values);
    } else if (command === MODEL_VERIFIER_COMMANDS.VERIFY)
      output = await verify(values);
    else if (command === MODEL_VERIFIER_COMMANDS.CHECK)
      output = await check(file);
    else if (command === MODEL_VERIFIER_COMMANDS.ADDRESS) {
      const key = await loadVerifierKey(
        modelVerifierLayout(process.env).key,
        true,
      );
      output = { ok: true, verifier: key.address };
    } else throw usage();
    console.log(JSON.stringify(output));
    return 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        ok: false,
        code:
          error instanceof ModelVerifierError
            ? error.code
            : MODEL_VERIFIER_CODES.INTERNAL,
      }),
    );
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();

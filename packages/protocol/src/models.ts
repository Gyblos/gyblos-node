import {
  MODEL_CLASSIFICATIONS,
  MODEL_IDS,
  PROTOCOL_ERROR_CODES,
  REASONING_LEVELS,
  TOKENIZER_ARTIFACT_LAYOUTS,
  TOKENIZER_PROFILES,
  type CatalogModelId,
  type ReasoningLevel,
  type TokenizerArtifactLayout,
  type TokenizerProfile,
} from './constants';
import { ProtocolError } from './errors';
import { publicIdentifier } from './public-validation';

export interface PublicTokenizer {
  repository: string;
  revision: string;
  sha256: string;
  configSha256: string;
  chatTemplateSha256: string | null;
  meteringProfile: TokenizerProfile;
  artifactDirectory: string | null;
}

export interface TokenizerProfileSpec {
  renderer: TokenizerProfile;
  artifacts: {
    layout: TokenizerArtifactLayout;
    chatTemplate: boolean;
  };
  controlSegments: boolean;
  output: {
    certifiedPrefix: boolean;
    streamCounter: boolean;
  };
}

function profileSpec(
  spec: TokenizerProfileSpec,
): Readonly<TokenizerProfileSpec> {
  return Object.freeze({
    ...spec,
    artifacts: Object.freeze(spec.artifacts),
    output: Object.freeze(spec.output),
  });
}

const TOKENIZER_PROFILE_SPECS: Readonly<
  Record<TokenizerProfile, Readonly<TokenizerProfileSpec>>
> = Object.freeze({
  [TOKENIZER_PROFILES.QWEN3]: profileSpec({
    renderer: TOKENIZER_PROFILES.QWEN3,
    artifacts: {
      layout: TOKENIZER_ARTIFACT_LAYOUTS.LEGACY_SHARED,
      chatTemplate: false,
    },
    controlSegments: false,
    output: {
      certifiedPrefix: true,
      streamCounter: true,
    },
  }),
  [TOKENIZER_PROFILES.QWEN3_6]: profileSpec({
    renderer: TOKENIZER_PROFILES.QWEN3_6,
    artifacts: {
      layout: TOKENIZER_ARTIFACT_LAYOUTS.PROFILE,
      chatTemplate: true,
    },
    controlSegments: false,
    output: {
      certifiedPrefix: false,
      streamCounter: true,
    },
  }),
  [TOKENIZER_PROFILES.DEEPSEEK_V41]: profileSpec({
    renderer: TOKENIZER_PROFILES.DEEPSEEK_V41,
    artifacts: {
      layout: TOKENIZER_ARTIFACT_LAYOUTS.PROFILE,
      chatTemplate: false,
    },
    controlSegments: false,
    output: {
      certifiedPrefix: false,
      streamCounter: true,
    },
  }),
  [TOKENIZER_PROFILES.QWEN4]: profileSpec({
    renderer: TOKENIZER_PROFILES.QWEN4,
    artifacts: {
      layout: TOKENIZER_ARTIFACT_LAYOUTS.PROFILE,
      chatTemplate: true,
    },
    controlSegments: true,
    output: {
      certifiedPrefix: false,
      streamCounter: true,
    },
  }),
});

export function tokenizerProfileSpec(
  profile: TokenizerProfile,
): Readonly<TokenizerProfileSpec> {
  return TOKENIZER_PROFILE_SPECS[profile];
}

export function pinnedTokenizerUsesChatTemplate(
  pin: Readonly<PublicTokenizer>,
): boolean {
  const expected = tokenizerProfileSpec(pin.meteringProfile).artifacts
    .chatTemplate;
  if ((pin.chatTemplateSha256 !== null) !== expected)
    throw new ProtocolError(
      PROTOCOL_ERROR_CODES.INVALID_TOKENIZER_PROFILE,
      'Tokenizer metering profile artifact mismatch.',
    );
  return expected;
}

export interface ReasoningSupport {
  levels: readonly ReasoningLevel[];
  defaultReasoning: ReasoningLevel;
}

export interface CatalogModel {
  id: CatalogModelId;
  aliases: readonly string[];
  openWeights: boolean | null;
  tokenizer: Readonly<PublicTokenizer> | null;
  reasoning: Readonly<ReasoningSupport> | null;
}

export type ModelResolution =
  | {
      kind: typeof MODEL_CLASSIFICATIONS.CATALOG;
      model: Readonly<CatalogModel>;
    }
  | { kind: typeof MODEL_CLASSIFICATIONS.CUSTOM; modelId: string };

interface EntryOptions {
  aliases?: string[];
  tokenizer?: PublicTokenizer;
  reasoning?: ReasoningSupport;
}

function entry(
  id: CatalogModelId,
  options: EntryOptions = {},
): Readonly<CatalogModel> {
  const { aliases = [], tokenizer, reasoning } = options;
  return Object.freeze({
    id,
    aliases: Object.freeze(aliases),
    openWeights: null,
    tokenizer: tokenizer === undefined ? null : Object.freeze(tokenizer),
    reasoning:
      reasoning === undefined
        ? null
        : Object.freeze({
            levels: Object.freeze([...reasoning.levels]),
            defaultReasoning: reasoning.defaultReasoning,
          }),
  });
}

const THINKING_SWITCH: ReasoningSupport = {
  levels: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
  defaultReasoning: REASONING_LEVELS.OFF,
};
const GPT_OSS_EFFORT: ReasoningSupport = {
  levels: [
    REASONING_LEVELS.LOW,
    REASONING_LEVELS.MEDIUM,
    REASONING_LEVELS.HIGH,
  ],
  defaultReasoning: REASONING_LEVELS.LOW,
};
const NO_REASONING: ReasoningSupport = {
  levels: [REASONING_LEVELS.OFF],
  defaultReasoning: REASONING_LEVELS.OFF,
};

// The Qwen3 hybrid models share one public tokenizer and chat template: every member's tokenizer.json and
// tokenizer_config.json hash to this pair (Hugging Face, checked 2026-11-21), which the recount uses.
const QWEN3_TOKENIZER = {
  sha256: 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4',
  configSha256:
    'd5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101',
} as const;
const qwen3 = (size: string, revision: string): PublicTokenizer => ({
  repository: `Qwen/Qwen3-${size}`,
  revision,
  chatTemplateSha256: null,
  meteringProfile: TOKENIZER_PROFILES.QWEN3,
  artifactDirectory: null,
  ...QWEN3_TOKENIZER,
});

const QWEN3_6_TOKENIZER = {
  sha256: '5f9e4d4901a92b997e463c1f46055088b6cca5ca61a6522d1b9f64c4bb81cb42',
  configSha256:
    'a39230de929388c748904265340616449f3bdeeb324d99385c6243d0577f98ed',
  chatTemplateSha256:
    '1b8361565cc35d47551d342214cff341c0f1a9685ce529c7ce31de0ed3616248',
  meteringProfile: TOKENIZER_PROFILES.QWEN3_6,
  artifactDirectory: null,
} as const;

const DEEPSEEK_V41_TOKENIZER = {
  sha256: 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  configSha256:
    '6ac8c8dc065ed118161d02dd532749ae3f52c243deac27872134fae2f50d8547',
  chatTemplateSha256: null,
  meteringProfile: TOKENIZER_PROFILES.DEEPSEEK_V41,
  artifactDirectory: null,
} as const;

const QWEN4_TOKENIZER = {
  sha256: 'acfb8b5f1aefe5b6705cb33f4bd82e0525efcd6c26658f26a15397696983262e',
  configSha256:
    '316eca8075beddb07a7b31357de252d0a208b9e550d44ec723459e46c8dafda9',
  chatTemplateSha256:
    '33d8fe1cbc49b3320af4afe54b00b9cb14dbf26745e2284fa601bbf46eb958e0',
  meteringProfile: TOKENIZER_PROFILES.QWEN4,
  artifactDirectory: 'tokenizer-compat',
} as const;

export const MODEL_CATALOG: readonly Readonly<CatalogModel>[] = Object.freeze([
  entry(MODEL_IDS.QWEN3_30B_A3B, {
    aliases: ['qwen3:30b-a3b-q4_K_M'],
    tokenizer: qwen3('30B-A3B', 'ad44e777bcd18fa416d9da3bd8f70d33ebb85d39'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_235B_A22B, {
    tokenizer: qwen3('235B-A22B', '8efa61729e24bd65b1d152b5ab5409052aa80e65'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214, {
    tokenizer: {
      repository: 'deepseek-ai/DeepSeek-V4.1-Flash-1214',
      revision: '1589ebaad349c28fa53ee02584ff0b48c1728522',
      ...DEEPSEEK_V41_TOKENIZER,
    },
  }),
  entry(MODEL_IDS.KIMI_K3),
  entry(MODEL_IDS.GLM_5_3_FLASH),
  entry(MODEL_IDS.GPT_OSS_120B, { reasoning: GPT_OSS_EFFORT }),
  entry(MODEL_IDS.GPT_OSS_20B, { reasoning: GPT_OSS_EFFORT }),
  entry(MODEL_IDS.LLAMA_3_3_70B, { reasoning: NO_REASONING }),
  entry(MODEL_IDS.GEMMA_4_26B, { reasoning: THINKING_SWITCH }),
  entry(MODEL_IDS.QWEN3_0_6B, {
    aliases: ['qwen3:0.6b'],
    tokenizer: qwen3('0.6B', 'c1899de289a04d12100db370d81485cdf75e47ca'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_1_7B, {
    aliases: ['qwen3:1.7b'],
    tokenizer: qwen3('1.7B', '70d244cc86ccca08cf5af4e1e306ecf908b1ad5e'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_4B, {
    // Ollama's bare qwen3:4b tag may name the 2507 build, which has another template; no alias.
    tokenizer: qwen3('4B', '1cfa9a7208912126459214e8b04321603b3df60c'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_8B, {
    aliases: ['qwen3:8b'],
    tokenizer: qwen3('8B', 'b968826d9c46dd6066d109eabc6255188de91218'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_14B, {
    aliases: ['qwen3:14b'],
    tokenizer: qwen3('14B', '40c069824f4251a91eefaf281ebe4c544efd3e18'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_32B, {
    aliases: ['qwen3:32b'],
    tokenizer: qwen3('32B', '9216db5781bf21249d130ec9da846c4624c16137'),
    reasoning: THINKING_SWITCH,
  }),
  entry(MODEL_IDS.QWEN3_8_27B),
  entry(MODEL_IDS.INKLING_2_MINI),
  entry(MODEL_IDS.QWEN3_6_35B_A3B, {
    tokenizer: {
      repository: 'Qwen/Qwen3.6-35B-A3B',
      revision: '345d467b117d1fd5eda9b879a5988de9ae5f47a7',
      ...QWEN3_6_TOKENIZER,
    },
  }),
  entry(MODEL_IDS.QWEN4_35B_A3B, {
    tokenizer: {
      repository: 'Qwen/Qwen4-35B-A3B',
      revision: 'c93e56b88723044caa5fb44d752795e41f7a0cc8',
      ...QWEN4_TOKENIZER,
    },
  }),
]);

export function pinnedTokenizer(
  value: string,
): Readonly<PublicTokenizer> | null {
  const resolved = resolveModel(value);
  return resolved.kind === MODEL_CLASSIFICATIONS.CATALOG
    ? resolved.model.tokenizer
    : null;
}

export function usesPinnedTokenizer(value: string): boolean {
  return pinnedTokenizer(value) !== null;
}

export function usesCertifiedOutputPrefixes(value: string): boolean {
  const pin = pinnedTokenizer(value);
  return pin
    ? tokenizerProfileSpec(pin.meteringProfile).output.certifiedPrefix
    : false;
}

export function resolveModel(value: string): ModelResolution {
  const modelId = publicIdentifier(value);
  const model = MODEL_CATALOG.find(
    (entry) => entry.id === modelId || entry.aliases.includes(modelId),
  );
  return model
    ? { kind: MODEL_CLASSIFICATIONS.CATALOG, model }
    : { kind: MODEL_CLASSIFICATIONS.CUSTOM, modelId };
}

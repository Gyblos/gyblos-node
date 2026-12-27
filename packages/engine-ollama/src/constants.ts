// Pinned model (qwen3:0.6b digest, tokenizer and config hashes, template mode), deterministic generation
// settings and prompt/output size limits.
import {
  INFERENCE_REQUEST_LIMITS,
  TOKENIZER_SDK_VERSION,
} from '@gyblos/config';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';

export const MODEL = {
  name: 'qwen3:0.6b',
  digest: '7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435',
  quantization: 'Q4_K_M',
  publicModel: 'Qwen/Qwen3-0.6B',
  revision: 'c1899de289a04d12100db370d81485cdf75e47ca',
  tokenizerVersion: `@huggingface/tokenizers@${TOKENIZER_SDK_VERSION}`,
  tokenizerSha256:
    'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4',
  configSha256:
    'd5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101',
  templateMode:
    'conversation/no-tools/enable_thinking=false/add_generation_prompt=true',
} as const;

export const QWEN_CONTROL_MARKER =
  /<\|(?:endoftext|(?:im|object_ref|box|quad|vision|audio)_(?:start|end)|(?:vision|image|video|audio|fim)_pad|fim_(?:prefix|middle|suffix)|repo_name|file_sep)\|>/
    .source;

export const READINESS_GENERATION = {
  prompt: 'Reply OK.',
  maxTokens: 1,
  residencyMs: 5 * 60_000,
} as const;

export const GENERATION = {
  // The adapter's default context, which paid offers and the lab's evidence keep; a free offer gets
  // FREE_CONTEXT_TOKENS unless it sets its own, up to MODEL_LIMITS.maxContextTokens.
  numCtx: 2048,
  seed: 42,
  temperature: 0,
  keepAlive: `${READINESS_GENERATION.residencyMs}ms`,
} as const;

// A free offer's default context: room for a conversation and a long answer.
export const FREE_CONTEXT_TOKENS = 8192;

export const MODEL_LIMITS = {
  // The lab's inference evidence keeps the original bounded request.
  requestMaxOutputTokens: 128,
  // Qwen3-0.6B's native context; the model card's longer window needs rope scaling Ollama does not set.
  minContextTokens: 1024,
  // A lone prompt on the paid and lab paths keeps its original bound.
  maxPromptCharacters: INFERENCE_REQUEST_LIMITS.maxPromptCharacters,
  maxContextTokens: 32768,
  maxSchemaValues: 1000,
  maxToolJsonDepth: 512,
  maxSchemaChoices: 50,
  schemaNamesPerChoice: 5,
  maxSchemaLength: 100_000,
  maxConversationCharacters: BATCH_CHANNEL.requestBytes,
  maxFrameCharacters: 1_000_000,
  // The free channel's output bytes.
  maxOutputCharacters: 262144,
} as const;

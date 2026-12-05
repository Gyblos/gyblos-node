// HTTP routes shared by node and buyer. Local file locations live in home.ts.
export const ROUTES = {
  health: '/health',
  inference: '/v1/chat/completions',
  agentBase: '/v1',
  ollamaTags: '/api/tags',
  ollamaChat: '/api/chat',
  ollamaGenerate: '/api/generate',
  inferenceDefinition: 'POST /v1/chat/completions',
} as const;

export const MANAGED_CHAT = {
  path: '/v1/gyblos/managed-chat',
  requestId: 'x-request-id',
  seller: 'gyblos-managed-seller',
  model: 'gyblos-managed-model',
  maximum: 'gyblos-managed-max-atomic',
  input: 'gyblos-managed-input-per-mtok',
  output: 'gyblos-managed-output-per-mtok',
} as const;

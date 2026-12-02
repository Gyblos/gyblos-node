// Owns the dedicated Solana devnet test wallet for real-network laboratory runs.
// INTENTIONAL PUBLIC TEST KEY: committing this secret key is a deliberate founder decision, not an
// accidental exposure. This wallet exists only for automated devnet tests. It must never hold mainnet
// assets: devnet SOL and devnet USDC are worthless test tokens, so exposing them costs nothing. Never
// replace these bytes with any key that controls real funds; rotate them if they ever do.
export const DEVNET_TEST_WALLET = {
  address: '27b9xbp1dbKDAzE2JExN1ggss7PwdkF99t6NoZE6pEPn',
  secretKeyBase64:
    's8VS3Fi35n637oLH1u+4anQ72mKrnT8ykNdSxRc5nugQi8pUbTSTykdHFrSIBXosfQvi9qsxTTKR4R2/0BWlxQ==',
} as const;

export function devnetTestWalletBytes(): Uint8Array {
  return Uint8Array.from(
    Buffer.from(DEVNET_TEST_WALLET.secretKeyBase64, 'base64'),
  );
}

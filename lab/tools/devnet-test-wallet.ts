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

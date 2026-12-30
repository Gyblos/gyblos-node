import { canonicalJson } from './canonical';
import {
  CONTROL_LIMITS,
  FREE_CREDIT,
  FREE_CREDIT_CODES,
  type FreeCreditCode,
  type FreeCreditMessage,
} from './constants';
import {
  creditDomain,
  hasCacheCount,
  hasCacheRate,
  type FreeCreditUsage,
} from './free-credit-pricing';
import {
  bytesHex,
  publicAddress,
  publicAddressBytes,
  publicHex,
  publicIdentifier,
  publicInteger,
  publicObject,
} from './public-validation';
import { sign, verify, type Signer } from './signing';

export { freeCreditCost } from './free-credit-pricing';
export {
  WELCOME_OFFER_DIGEST,
  CLAIM_ERRORS,
  CLAIM_STATUS,
} from './free-credit-constants';

const GRANT_KEYS = [
  'version',
  'grantId',
  'buyer',
  'valueUsdMicros',
  'issuedAt',
] as const;
const USE_KEYS = [
  'grantId',
  'useId',
  'seller',
  'modelId',
  'inputUsdMicrosPerMillion',
  'outputUsdMicrosPerMillion',
  'maxUsdMicros',
] as const;
const REPORT_KEYS = ['useId', 'seller', 'inputTokens', 'outputTokens'] as const;
const CLAIM_KEYS = [
  'claim',
  'offerDigest',
  'buyer',
  'accountId',
  'createdAt',
  'issuedAt',
] as const;

export interface FreeCreditGrantPayload {
  version: typeof FREE_CREDIT.version;
  grantId: string;
  buyer: string;
  valueUsdMicros: number;
  issuedAt: number;
}
export interface FreeCreditUsePayload {
  grantId: string;
  useId: string;
  seller: string;
  modelId: string;
  inputUsdMicrosPerMillion: number;
  cachedInputUsdMicrosPerMillion?: number;
  outputUsdMicrosPerMillion: number;
  maxUsdMicros: number;
}
export interface FreeCreditClaimPayload {
  claim: boolean;
  offerDigest: string;
  accountId: number;
  createdAt: number;
  issuedAt: number;
  buyer: string;
}

interface FreeCreditReportPayload extends FreeCreditUsage {
  useId: string;
  seller: string;
}

type FreeCreditMessagePayload =
  | FreeCreditGrantPayload
  | FreeCreditClaimPayload
  | FreeCreditUsePayload
  | FreeCreditReportPayload;

export class FreeCreditError extends Error {
  constructor(readonly code: FreeCreditCode) {
    super(code);
    this.name = 'FreeCreditError';
  }
}

function fail(code: FreeCreditCode = FREE_CREDIT_CODES.INVALID): never {
  throw new FreeCreditError(code);
}

function boundary<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof FreeCreditError) throw error;
    return fail();
  }
}

function parseGrantPayload(value: unknown): FreeCreditGrantPayload {
  return boundary(() => {
    const row = publicObject(value, GRANT_KEYS);
    if (row.version !== FREE_CREDIT.version) return fail();
    const issuedAt = publicInteger(row.issuedAt);
    return {
      version: FREE_CREDIT.version,
      grantId: publicHex(row.grantId, FREE_CREDIT.idBytes),
      buyer: publicAddress(row.buyer),
      valueUsdMicros: publicInteger(row.valueUsdMicros, 1),
      issuedAt,
    };
  });
}

export function parseFreeCreditUsePayload(
  value: unknown,
): FreeCreditUsePayload {
  return boundary(() => {
    const cached = hasCacheRate(value);
    const row = publicObject(
      value,
      cached ? [...USE_KEYS, 'cachedInputUsdMicrosPerMillion'] : USE_KEYS,
    );
    const inputUsdMicrosPerMillion = publicInteger(
      row.inputUsdMicrosPerMillion,
    );
    if (inputUsdMicrosPerMillion === 0 && row.outputUsdMicrosPerMillion === 0)
      return fail();
    return {
      grantId: publicHex(row.grantId, FREE_CREDIT.idBytes),
      useId: publicHex(row.useId, FREE_CREDIT.idBytes),
      seller: publicAddress(row.seller),
      modelId: publicIdentifier(row.modelId),
      inputUsdMicrosPerMillion,
      ...(cached && {
        cachedInputUsdMicrosPerMillion: publicInteger(
          row.cachedInputUsdMicrosPerMillion,
          0,
          inputUsdMicrosPerMillion,
        ),
      }),
      outputUsdMicrosPerMillion: publicInteger(row.outputUsdMicrosPerMillion),
      maxUsdMicros: publicInteger(row.maxUsdMicros, 1),
    };
  });
}

export function parseFreeCreditReportPayload(
  value: unknown,
): FreeCreditReportPayload {
  return boundary(() => {
    const cached = hasCacheCount(value);
    const row = publicObject(
      value,
      cached ? [...REPORT_KEYS, 'cachedInputTokens'] : REPORT_KEYS,
    );
    const inputTokens = publicInteger(row.inputTokens);
    return {
      useId: publicHex(row.useId, FREE_CREDIT.idBytes),
      seller: publicAddress(row.seller),
      inputTokens,
      ...(cached && {
        cachedInputTokens:
          row.cachedInputTokens === null
            ? null
            : publicInteger(row.cachedInputTokens, 0, inputTokens),
      }),
      outputTokens: publicInteger(row.outputTokens),
    };
  });
}

function parseClaimPayload(value: unknown): FreeCreditClaimPayload {
  return boundary(() => {
    const row = publicObject(value, CLAIM_KEYS);
    if (typeof row.claim !== 'boolean') return fail();
    return {
      claim: row.claim,
      offerDigest: publicHex(row.offerDigest, CONTROL_LIMITS.digestBytes),
      buyer: publicAddress(row.buyer),
      accountId: publicInteger(row.accountId, 1),
      createdAt: publicInteger(row.createdAt),
      issuedAt: publicInteger(row.issuedAt),
    };
  });
}

function parseMessage(
  kind: FreeCreditMessage,
  value: unknown,
): FreeCreditMessagePayload {
  if (kind === 'grant') return parseGrantPayload(value);
  if (kind === 'claim') return parseClaimPayload(value);
  if (kind === 'report') return parseFreeCreditReportPayload(value);
  return parseFreeCreditUsePayload(value);
}

function base64Encode(bytes: Readonly<Uint8Array>): string {
  return btoa(String.fromCharCode(...bytes));
}

function base64Decode(value: string): Uint8Array<ArrayBuffer> {
  return boundary(() => {
    const bytes = Uint8Array.from(atob(value), (character) =>
      character.charCodeAt(0),
    );
    if (base64Encode(bytes) !== value) return fail();
    return bytes;
  });
}

function decodeSignature(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bytes = base64Decode(value);
    return bytes.length === FREE_CREDIT.signatureBytes ? bytes : null;
  } catch {
    return null;
  }
}

function encodeToken(
  prefix: string,
  payload: unknown,
  signature: string,
): string {
  return [
    prefix,
    base64Encode(new TextEncoder().encode(canonicalJson(payload))),
    signature,
  ].join('.');
}

function parseSignedToken<T>(
  value: unknown,
  prefix: string,
  parsePayload: (payload: unknown) => T,
): { payload: T; signature: string } {
  return boundary(() => {
    if (
      typeof value !== 'string' ||
      value.length > FREE_CREDIT.maxTokenCharacters
    )
      return fail();
    const [head, body, signature, ...rest] = value.split('.');
    if (
      head !== prefix ||
      body === undefined ||
      signature === undefined ||
      rest.length > 0
    )
      return fail();
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(base64Decode(body));
    const payload = parsePayload(JSON.parse(text));
    if (text !== canonicalJson(payload)) return fail();
    if (decodeSignature(signature) === null) return fail();
    return { payload, signature };
  });
}

export function parseFreeCreditToken(value: unknown): {
  payload: FreeCreditGrantPayload;
  signature: string;
} {
  return parseSignedToken(value, FREE_CREDIT.prefix, parseGrantPayload);
}

export async function signFreeCreditMessage(
  kind: FreeCreditMessage,
  value: unknown,
  signer: Signer,
): Promise<string> {
  const payload = parseMessage(kind, value);
  const signature = await sign(creditDomain(kind, payload), payload, signer);
  if (signature.length !== FREE_CREDIT.signatureBytes)
    return fail(FREE_CREDIT_CODES.SIGNATURE);
  return base64Encode(signature);
}

export async function verifyFreeCreditMessage(
  kind: FreeCreditMessage,
  value: unknown,
  publicKey: string,
  signature: string,
): Promise<boolean> {
  const payload = parseMessage(kind, value);
  const bytes = decodeSignature(signature);
  if (bytes === null) return false;
  return verify(
    creditDomain(kind, payload),
    payload,
    publicAddressBytes(publicKey),
    bytes,
  ).catch(() => false);
}

export async function signFreeCreditGrant(
  value: unknown,
  signer: Signer,
  grantKey: string,
): Promise<string> {
  const payload = parseGrantPayload(value);
  const signature = await signFreeCreditMessage('grant', payload, signer);
  if (!(await verifyFreeCreditMessage('grant', payload, grantKey, signature)))
    return fail(FREE_CREDIT_CODES.SIGNATURE);
  return encodeToken(FREE_CREDIT.prefix, payload, signature);
}

export async function verifyFreeCreditGrant(
  value: unknown,
  grantKey: string,
): Promise<FreeCreditGrantPayload> {
  const { payload, signature } = parseFreeCreditToken(value);
  if (!(await verifyFreeCreditMessage('grant', payload, grantKey, signature)))
    return fail(FREE_CREDIT_CODES.SIGNATURE);
  return payload;
}

export async function signFreeCreditClaim(
  value: unknown,
  signer: Signer,
): Promise<string> {
  const payload = parseClaimPayload(value);
  const signature = await signFreeCreditMessage('claim', payload, signer);
  return encodeToken(FREE_CREDIT.claimPrefix, payload, signature);
}

export async function verifyFreeCreditClaim(
  value: unknown,
  issuerKey: string,
): Promise<FreeCreditClaimPayload> {
  const { payload, signature } = parseSignedToken(
    value,
    FREE_CREDIT.claimPrefix,
    parseClaimPayload,
  );
  if (!(await verifyFreeCreditMessage('claim', payload, issuerKey, signature)))
    return fail(FREE_CREDIT_CODES.SIGNATURE);
  return payload;
}

export interface CreditOfferTerms {
  claimCap: number;
  grantTtlDays: number;
  grantValueUsdMicros: number;
  minAccountAgeMonths: number;
  models: readonly string[];
  designatedSellers: readonly string[];
}
export async function creditOfferDigest(terms: CreditOfferTerms) {
  const {
    claimCap,
    grantTtlDays,
    grantValueUsdMicros,
    minAccountAgeMonths,
    models,
    designatedSellers,
  } = terms;
  const bytes = new TextEncoder().encode(
    canonicalJson({
      claimCap,
      grantTtlDays,
      grantValueUsdMicros,
      minAccountAgeMonths,
      models,
      designatedSellers,
    }),
  );
  return bytesHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

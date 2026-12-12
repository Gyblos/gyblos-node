import { failureEntry } from './cli-failure';
import { urlOrigin } from './cli-format';
import { jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';
import {
  homeEnvironmentOf,
  sellerIdentity,
  type SellerOutput,
} from './seller-home';

export function registerFailure(
  output: SellerOutput,
  json: boolean,
  code: string,
  hint: string,
) {
  if (json)
    return jsonFailure(
      { stdout: output.document ?? output.stdout },
      failureEntry(code),
      `${code}: ${hint}`,
      EXIT.failure,
      { code },
    );
  output.stderr(`${code}: ${hint}\n`);
  return EXIT.failure;
}

export async function registerSellerIdentity(
  output: SellerOutput,
  json: boolean,
): Promise<
  | { identity: NonNullable<Awaited<ReturnType<typeof sellerIdentity>>> }
  | { exit: number }
> {
  let refusal: string | undefined;
  const identity = await sellerIdentity(
    homeEnvironmentOf(output),
    output,
    (code) => {
      refusal = code;
    },
  );
  if (identity) return { identity };
  if (!json) return { exit: EXIT.failure };
  return {
    exit: jsonFailure(
      { stdout: output.document ?? output.stdout },
      failureEntry(refusal),
      'no usable seller role in this home',
      EXIT.failure,
      { code: refusal ?? null },
    ),
  };
}

export function emitRegisterSuccess(
  output: SellerOutput,
  identity: { nodeId: string; owner: string },
  discovery: { url: string; publish: boolean },
  registered: boolean,
  payToDiffers: boolean,
) {
  jsonSuccess(
    { stdout: output.document ?? output.stdout },
    {
      nodeId: identity.nodeId,
      owner: identity.owner,
      discovery: urlOrigin(discovery.url),
      registered,
      already: !registered,
      publishing: discovery.publish,
      payToDiffers,
    },
  );
}

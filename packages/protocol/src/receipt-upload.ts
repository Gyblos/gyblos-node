// A node signs its receipts and uploader-reported timing/offer facts; source clocks remain distinct.
// The envelope attests those claims only; each receipt keeps its own node signatures.
// Freshness, replay and storage belong to the collector.
import { CONTROL_CODES, CONTROL_LIMITS } from './constants';
import {
  controlFail,
  controlHex,
  controlObject,
  controlVerify,
} from './control-validation';
import { bytesHex, hexBytes } from './public-validation';
import {
  isReceiptUploadAppVersion,
  parseReceiptUpload,
} from './receipt-upload-parser';
import type {
  ReceiptUploadV1,
  SignedReceiptUpload,
} from './receipt-upload-types';
import { RECEIPT_UPLOAD } from './receipt-upload/constants';
import { sign, type Signer } from './signing';

export type * from './receipt-upload-types';
export { isReceiptUploadAppVersion, parseReceiptUpload };
export {
  RECEIPT_UPLOAD,
  RECEIPT_UPLOAD_ARCHES,
  RECEIPT_UPLOAD_CLIENTS,
  RECEIPT_UPLOAD_PLATFORMS,
} from './receipt-upload/constants';

export async function signReceiptUpload(
  value: ReceiptUploadV1,
  signer: Signer,
): Promise<SignedReceiptUpload> {
  const upload = parseReceiptUpload(value);
  const signature = Uint8Array.from(
    await sign(RECEIPT_UPLOAD.domain, upload, signer),
  );
  if (
    signature.length !== CONTROL_LIMITS.signatureBytes ||
    !(await controlVerify(
      RECEIPT_UPLOAD.domain,
      upload,
      hexBytes(upload.uploaderNodeId),
      signature,
    ))
  )
    return controlFail(CONTROL_CODES.SIGNATURE);
  return { upload, signature: bytesHex(signature) };
}

// Checks the envelope only: strict parse (structure, party binding) and the uploader's signature.
// Receipt node signatures are NOT verified; the caller must verify each receipt before trusting it,
// for example with its version's contract. This lets a collector spend admission on a signed envelope
// before the receipt work.
export async function verifyReceiptUploadEnvelope(
  value: unknown,
): Promise<SignedReceiptUpload> {
  const input = controlObject(value, ['upload', 'signature']);
  // Parse and detach everything before any crypto yields; later caller mutation changes nothing.
  const upload = parseReceiptUpload(input.upload);
  const signature = controlHex(input.signature, CONTROL_LIMITS.signatureBytes);
  if (
    !(await controlVerify(
      RECEIPT_UPLOAD.domain,
      upload,
      hexBytes(upload.uploaderNodeId),
      hexBytes(signature),
    ))
  )
    return controlFail(CONTROL_CODES.SIGNATURE);
  return { upload, signature };
}

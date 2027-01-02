// Owns the shape of the discovery index's seller answers as the explorer keeps them: offered models,
// uptimes and sellers, checked at the boundary. Pure, no I/O.
import { parsePublicV2 } from '@gyblos/protocol/public-v2';
import { verifiedSellerPolicy } from '@gyblos/protocol/seller-policy';

import {
  integerText,
  list,
  nullable,
  num,
  record,
  SourceShapeError,
  text,
  timestamp,
} from './validate';

export interface ModelIdentity {
  modelId: string;
  variant: string | null;
  quantization: string | null;
}
export interface OfferedModel extends ModelIdentity {
  contextTokens: number;
  pricing: { inputAtomicPerMtok: string; outputAtomicPerMtok: string };
  acceptsCredits?: boolean;
}
export interface Uptime {
  firstSeenAt: number;
  generatedAt?: number;
  readAt?: number;
  windows: { days: number; ratio: number }[];
}
export interface Seller {
  nodeId: string;
  owner: string;
  models: OfferedModel[];
  uptime: Uptime | null;
}
// A seller as listed by /sellers, before its uptime is read.
export type Listed = Omit<Seller, 'uptime'>;

function price(value: unknown, where: string) {
  const read = integerText(value, where);
  if (read.startsWith('-')) throw new SourceShapeError(where);
  return read;
}

function offeredModel(value: unknown): OfferedModel {
  const source = record(value, 'model');
  const pricing = record(source.pricing, 'model.pricing');
  const optional = (field: unknown, where: string) =>
    nullable(field, (present) => text(present, where));
  return {
    modelId: text(source.modelId, 'model.modelId'),
    variant: optional(source.variant, 'model.variant'),
    quantization: optional(source.quantization, 'model.quantization'),
    contextTokens: num(source.contextTokens, 'model.contextTokens'),
    pricing: {
      inputAtomicPerMtok: price(pricing.inputAtomicPerMtok, 'pricing.input'),
      outputAtomicPerMtok: price(pricing.outputAtomicPerMtok, 'pricing.output'),
    },
  };
}
export function uptime(value: unknown): Uptime {
  const source = record(value, 'uptime');
  return {
    firstSeenAt: timestamp(source.firstSeenAt, 'uptime.firstSeenAt'),
    ...(source.generatedAt === undefined
      ? {}
      : { generatedAt: timestamp(source.generatedAt, 'uptime.generatedAt') }),
    windows: list(source.windows, 'uptime.windows').map((entry) => {
      const window = record(entry, 'uptime.window');
      return {
        days: num(window.days, 'window.days'),
        ratio: num(window.ratio, 'window.ratio'),
      };
    }),
  };
}
async function declaredOffers(
  catalog: Record<string, unknown>,
  proof: unknown,
) {
  if (proof === undefined) return undefined;
  try {
    const signed = {
      record: parsePublicV2(catalog.record),
      signature: text(catalog.signature, 'catalog.signature'),
    };
    return (await verifiedSellerPolicy(signed, proof))?.offers;
  } catch {
    return undefined;
  }
}
export async function listedSeller(value: unknown): Promise<Listed> {
  const entry = record(value, 'seller');
  const catalog = record(entry.catalog, 'catalog');
  const signed = record(catalog.record, 'catalog.record');
  const declared = await declaredOffers(catalog, entry.policy);
  return {
    nodeId: text(signed.nodeId, 'record.nodeId'),
    owner: text(signed.owner, 'record.owner'),
    models: list(signed.models, 'record.models').map((model, index) => {
      const offer = declared?.[index];
      return {
        ...offeredModel(model),
        ...(offer && { acceptsCredits: offer.acceptsGyblosCredits }),
      };
    }),
  };
}

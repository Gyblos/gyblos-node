import { CONTROL_METHODS } from '@gyblos/protocol/constants';
import type { ControlService } from '@gyblos/transport-iroh/control-server';

export const strictPriceSeller =
  (asked: unknown[] = []) =>
  (service: ControlService): ControlService => ({
    ...service,
    respond(value, peer, signal) {
      const query = value as {
        method?: string;
        params?: { priceCeilings?: object };
      };
      if (query.method !== CONTROL_METHODS.OFFER)
        return service.respond(value, peer, signal);
      asked.push(query.params);
      const prices = Object.keys(query.params?.priceCeilings ?? {});
      const known = prices.every((field) =>
        ['inputAtomicPerMtok', 'outputAtomicPerMtok'].includes(field),
      );
      return service.respond(
        known
          ? value
          : { ...query, params: { ...query.params, priceCeilings: null } },
        peer,
        signal,
      );
    },
  });

export const olderSeller =
  (askedLong: boolean[] = []) =>
  (service: ControlService): ControlService => ({
    ...service,
    respond(value, peer, signal) {
      const query = value as {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (query.method !== CONTROL_METHODS.OFFER)
        return service.respond(value, peer, signal);
      const long = ['longAnswer', 'longInput'].some((field) =>
        Object.hasOwn(query.params ?? {}, field),
      );
      askedLong.push(long);
      return service.respond(
        long
          ? { ...query, params: { ...query.params, longAnswer: 'unknown' } }
          : value,
        peer,
        signal,
      );
    },
  });

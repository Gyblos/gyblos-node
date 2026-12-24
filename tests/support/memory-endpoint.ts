import type { Connection, Endpoint, EndpointAddr } from '@number0/iroh';

import { createSellerControlService } from '@gyblos/node/control';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import {
  ControlFrameReader,
  encodeControlFrame,
} from '@gyblos/protocol/control-framing';
import type { ControlService } from '@gyblos/transport-iroh/control-server';

import type { controlFixture } from './control-fixture';

export function memoryEndpoint(
  source: Awaited<ReturnType<typeof controlFixture>>,
  wrap: (service: ControlService) => ControlService = (service) => service,
) {
  source.context.endpoint = { relayUrl: null, directAddresses: [] };
  const service = wrap(
    createSellerControlService({
      context: source.context,
      ownerSigner: source.ownerSigner,
      nodeSigner: source.nodeSigner,
    }),
  );
  return {
    id: () => ({ toString: () => source.request.params.buyerNodeId }),
    connect: async (remote: EndpointAddr) => {
      if (remote.id().toString() !== source.catalog.nodeId)
        throw new Error('Synthetic unreachable seller');
      return {
        remoteId: () => remote.id(),
        closeReason: () => null,
        close: () => {},
        openBi: async () => {
          let response: Uint8Array = new Uint8Array();
          let offset = 0;
          return {
            send: {
              writeAll: async (bytes: number[]) => {
                const reader = new ControlFrameReader(
                  CONTROL_LIMITS.requestBytes,
                );
                reader.push(Uint8Array.from(bytes));
                response = encodeControlFrame(
                  await service.respond(
                    reader.finish(),
                    source.request.params.buyerNodeId,
                    new AbortController().signal,
                  ),
                  CONTROL_LIMITS.responseBytes,
                );
              },
              finish: async () => {},
            },
            recv: {
              readExact: async (size: number) => {
                const bytes = response.slice(offset, offset + size);
                offset += size;
                return [...bytes];
              },
              read: async () => [],
            },
          };
        },
      } as unknown as Connection;
    },
  } as unknown as Endpoint;
}

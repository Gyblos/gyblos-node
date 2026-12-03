import { subscribe } from 'node:diagnostics_channel';
import { errorMonitor } from 'node:events';
import { Socket } from 'node:net';

export function observeConnectionRefusal() {
  subscribe('net.client.socket', (value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !('socket' in value) ||
      !(value.socket instanceof Socket)
    )
      return;
    value.socket.once(errorMonitor, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED')
        process.send?.('buyer-connection-refused');
    });
  });
}

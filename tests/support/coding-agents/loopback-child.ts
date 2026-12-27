import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

const [port, socketPath, program, ...args] = process.argv.slice(2);
if (!port || !socketPath || !program)
  throw new Error('Expected a port, a socket path and a program');

const bridge = createServer((client) => {
  const upstream = connect(socketPath);
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream).pipe(client);
});
bridge.listen(Number(port), '127.0.0.1', () => {
  const child = spawn(program, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.on('error', () => process.exit(127));
  child.on('exit', (code) => process.exit(code ?? 1));
});
process.stdin.on('end', () => process.exit(1));
process.stdin.on('error', () => process.exit(1));
process.stdin.resume();

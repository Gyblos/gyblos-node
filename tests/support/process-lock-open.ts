import { open } from 'node:fs/promises';

const [path] = process.argv.slice(2);
if (!path) throw new Error('lock path missing');
const file = await open(path, 'r');
console.log('open');
process.stdin.resume();
process.stdin.once('end', () => void file.close());

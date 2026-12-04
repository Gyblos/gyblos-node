import { write } from 'node:fs';

type NoticeWriter = (fd: number, text: string, complete: () => void) => void;

export function foregroundNotice(fd: number, send: NoticeWriter = write) {
  let pending = false;
  return (line: string) => {
    if (pending) return;
    pending = true;
    try {
      send(fd, line, () => {
        pending = false;
      });
    } catch {
      pending = false;
    }
  };
}

import { join, normalize, sep } from 'node:path';

export const RENDERER_PROTOCOL = {
  SCHEME: 'gyblos',
  HOST: 'renderer',
  ENTRY: 'index.html',
} as const;

export const RENDERER_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: true,
  corsEnabled: true,
} as const;

export function rendererUrl(file: string = RENDERER_PROTOCOL.ENTRY) {
  return `${RENDERER_PROTOCOL.SCHEME}://${RENDERER_PROTOCOL.HOST}/${file}`;
}

export function rendererRequestPath(url: string, root: string) {
  let requested: URL;
  try {
    requested = new URL(url);
  } catch {
    return null;
  }
  if (
    requested.protocol !== `${RENDERER_PROTOCOL.SCHEME}:` ||
    requested.host !== RENDERER_PROTOCOL.HOST
  )
    return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(requested.pathname);
  } catch {
    return null;
  }
  const target = normalize(join(root, pathname));
  return target.startsWith(root + sep) ? target : null;
}

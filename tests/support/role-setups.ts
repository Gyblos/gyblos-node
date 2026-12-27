import { join } from 'node:path';

import { homeLayout, ROLE_FILES, ROLE_KEY_FILES } from '@gyblos/config/home';
import { setupRole } from '@gyblos/node/roles';
import { P2P_ROLES, type P2PRole } from '@gyblos/protocol/constants';

export const SETUP_MINT = '2vXUXK2rJTPtb7Wx9em4W9FdgtfD6HTnFxZz5oirLVcH';

export const setupIn = (home: string, role: P2PRole) => {
  process.env.GYBLOS_HOME = home;
  return setupRole({ role, mint: SETUP_MINT });
};

export const ROLE_SETUPS: Record<string, (home: string) => () => unknown> = {
  buyer: (home) => () => setupIn(home, P2P_ROLES.BUYER),
  seller: (home) => () => setupIn(home, P2P_ROLES.SELLER),
};

const KEYS = {
  buyer: [ROLE_FILES.nodeKey, ROLE_KEY_FILES.buyer],
  seller: [
    ROLE_FILES.nodeKey,
    ROLE_KEY_FILES.owner,
    ROLE_KEY_FILES.authorizer,
    ROLE_KEY_FILES.facilitator,
  ],
} as const;

export const roleFile = (home: string, role: P2PRole, name: string) =>
  join(homeLayout({ GYBLOS_HOME: home }).roles[role], name);
export const roleKeyPaths = (home: string, role: P2PRole) =>
  KEYS[role].map((name) => roleFile(home, role, name));

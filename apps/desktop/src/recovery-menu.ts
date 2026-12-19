import { Menu, MenuItem } from 'electron';

import { LOGIN_ACTION, type LoginState } from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';

import { DESKTOP_LOGIN } from './constants';
import { allowedLoginAction } from './login-model';

export function installRecoveryMenu(open: (network: SolanaNetwork) => void) {
  const menu = Menu.getApplicationMenu() ?? new Menu();
  const help = menu.items.find((item) => item.role === 'help')?.submenu;
  const recovery = new MenuItem({
    label: DESKTOP_LOGIN.HELP,
    enabled: false,
    submenu: [
      {
        label: 'Mainnet',
        accelerator: 'CmdOrCtrl+Alt+R',
        click: () => open(SOLANA_NETWORKS.MAINNET),
      },
      { label: 'Testnet', click: () => open(SOLANA_NETWORKS.DEVNET) },
    ],
  });
  if (help) help.append(recovery);
  else {
    const submenu = new Menu();
    submenu.append(recovery);
    menu.append(new MenuItem({ role: 'help', submenu }));
  }
  Menu.setApplicationMenu(menu);
  return {
    update(state: LoginState) {
      recovery.enabled = allowedLoginAction(state, LOGIN_ACTION.START);
    },
  };
}

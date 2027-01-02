// Mounts the buyer UI or the existing isolated compatibility smoke.
import { createRoot } from 'react-dom/client';

import { STARTUP_WINDOW } from './constants';
import { ignoreHeldEnter } from './ui/held-enter';
import { restoreInterfaceFont } from './ui/interface-font';
import { StartupSplash } from './ui/StartupSplash';

import './ui/buyer-styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing desktop root.');
restoreInterfaceFont();
window.addEventListener('keydown', ignoreHeldEnter, true);
const view = createRoot(root);
const query = new URLSearchParams(window.location.search);
if (query.get(STARTUP_WINDOW.QUERY) === STARTUP_WINDOW.QUERY_VALUE) {
  view.render(<StartupSplash />);
} else if (query.get('probe') === '1') {
  const { CompatibilityView } = await import('./compatibility-view');
  view.render(<CompatibilityView />);
} else {
  const { BuyerView } = await import('./buyer-view');
  view.render(<BuyerView />);
}

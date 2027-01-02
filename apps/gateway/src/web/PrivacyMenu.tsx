import { Shield01Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { Icon, Modal } from './common';
import { SidebarMenuButton, SidebarMenuItem } from './components/ui/sidebar';
import { PrivacyChoice, type Preferences } from './Privacy';

export function PrivacyMenu({ value }: { value: Preferences }) {
  const [open, show] = useState(false);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton tooltip="Privacy" onClick={() => show(true)}>
        <Icon icon={Shield01Icon} />
        <span>Privacy</span>
      </SidebarMenuButton>
      {open && (
        <Modal
          title="Privacy"
          dismiss={() => show(false)}
          busy={value.busy}
          description="Product analytics are optional. Security, billing and account usage records remain separate."
        >
          <PrivacyChoice value={value} />
        </Modal>
      )}
    </SidebarMenuItem>
  );
}

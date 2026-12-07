import {
  PORTAL_SECTION,
  useRemoteAccess,
  type PortalSection,
} from './portal-shared';
import { PortalKeys } from './PortalKeys';
import { PortalSharing } from './PortalSharing';
import { PortalUsage } from './PortalUsage';
import { useUsdcApiKeys } from './useUsdcApiKeys';

export type PortalKeysController = ReturnType<typeof useUsdcApiKeys>;

export function Portal({
  section,
  onSection,
}: {
  section: PortalSection;
  onSection: (section: PortalSection) => void;
}) {
  const keys = useUsdcApiKeys();
  const remote = useRemoteAccess();
  if (section === PORTAL_SECTION.KEYS)
    return <PortalKeys keys={keys} remote={remote} />;
  if (section === PORTAL_SECTION.USAGE)
    return <PortalUsage keys={keys} remote={remote} />;
  return (
    <PortalSharing
      keys={keys}
      remote={remote}
      onKeys={() => onSection(PORTAL_SECTION.KEYS)}
    />
  );
}

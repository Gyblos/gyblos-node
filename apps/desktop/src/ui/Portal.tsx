import { PORTAL_SECTION, type PortalSection } from './portal-shared';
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
  if (section === PORTAL_SECTION.KEYS) return <PortalKeys keys={keys} />;
  if (section === PORTAL_SECTION.USAGE) return <PortalUsage keys={keys} />;
  return (
    <PortalSharing keys={keys} onKeys={() => onSection(PORTAL_SECTION.KEYS)} />
  );
}

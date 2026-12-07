import { Applications } from './Applications';
import { Portal } from './Portal';
import { APP_MODE, type AppMode } from './portal-mode';
import type { PortalSection } from './portal-shared';

export function ToolsWorkspace({
  enabled,
  mode,
  section,
  onSection,
}: {
  enabled: boolean;
  mode: AppMode;
  section: PortalSection;
  onSection(section: PortalSection): void;
}) {
  if (enabled && mode === APP_MODE.PORTAL)
    return <Portal section={section} onSection={onSection} />;
  return <Applications />;
}

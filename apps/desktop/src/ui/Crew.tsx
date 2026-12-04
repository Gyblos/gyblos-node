import { CREW_SECTION, type CrewSection } from './crew-shared';
import { CrewKeys } from './CrewKeys';
import { CrewSharing } from './CrewSharing';
import { CrewUsage } from './CrewUsage';
import { useUsdcApiKeys } from './useUsdcApiKeys';

export type CrewKeysController = ReturnType<typeof useUsdcApiKeys>;

export function Crew({
  section,
  onSection,
}: {
  section: CrewSection;
  onSection: (section: CrewSection) => void;
}) {
  const keys = useUsdcApiKeys();
  if (section === CREW_SECTION.KEYS) return <CrewKeys keys={keys} />;
  if (section === CREW_SECTION.USAGE) return <CrewUsage keys={keys} />;
  return (
    <CrewSharing keys={keys} onKeys={() => onSection(CREW_SECTION.KEYS)} />
  );
}

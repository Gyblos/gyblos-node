import { CREW_SECTION, type CrewSection } from './crew-shared';
import { CrewKeys } from './CrewKeys';
import { CrewSharing } from './CrewSharing';
import { CrewUsage } from './CrewUsage';

export function Crew({
  section,
  onSection,
}: {
  section: CrewSection;
  onSection: (section: CrewSection) => void;
}) {
  if (section === CREW_SECTION.KEYS) return <CrewKeys />;
  if (section === CREW_SECTION.USAGE) return <CrewUsage />;
  return <CrewSharing onKeys={() => onSection(CREW_SECTION.KEYS)} />;
}

import { useEffect, useState } from 'react';

import { CREW_SECTION, type CrewSection } from './crew-shared';
import { CrewKeys } from './CrewKeys';
import { CrewSharing } from './CrewSharing';
import { CrewUsage } from './CrewUsage';

export { CREW_SECTION, type CrewSection };
export function Crew({ section }: { section: CrewSection }) {
  const [current, setCurrent] = useState(section);
  useEffect(() => setCurrent(section), [section]);
  if (current === CREW_SECTION.KEYS) return <CrewKeys />;
  if (current === CREW_SECTION.USAGE) return <CrewUsage />;
  return <CrewSharing onKeys={() => setCurrent(CREW_SECTION.KEYS)} />;
}

import { Globe, User } from '@phosphor-icons/react';

import { APP_MODE, portalModeOptions, type AppMode } from './portal-mode';
import { SegmentedControl } from './SegmentedControl';

export function PortalModeSwitch({
  enabled,
  value,
  onChange,
}: {
  enabled: boolean;
  value: AppMode;
  onChange(value: AppMode): void;
}) {
  const options = portalModeOptions(enabled);
  if (!options.length) return null;
  return (
    <SegmentedControl
      label="App mode"
      className="pk-mode-switch"
      value={value}
      onChange={onChange}
      options={options.map((option) =>
        option === APP_MODE.SOLO
          ? { value: option, label: 'Solo', icon: User }
          : { value: option, label: 'Portal', icon: Globe },
      )}
    />
  );
}

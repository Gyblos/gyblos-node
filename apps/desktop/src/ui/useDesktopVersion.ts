import { useEffect, useState } from 'react';

export function useDesktopVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    const read = window.desktopWindow?.version;
    if (!read) return;
    let active = true;
    read().then(
      (value) => {
        if (active) setVersion(value);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);
  return version;
}

import { useEffect, useState } from 'react';

export function useIsMobile() {
  const [desktop] = useState(() => window.matchMedia('(min-width: 48rem)'));
  const [mobile, setMobile] = useState(() => !desktop.matches);

  useEffect(() => {
    const update = () => setMobile(!desktop.matches);
    desktop.addEventListener('change', update);
    update();
    return () => desktop.removeEventListener('change', update);
  }, [desktop]);

  return mobile;
}

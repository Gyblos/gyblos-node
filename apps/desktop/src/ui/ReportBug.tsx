import { GithubLogo } from '@phosphor-icons/react';

import { DESKTOP_LINKS } from '../links/model';
import { Button } from './UI';

export function ReportBugButton() {
  return (
    <Button
      className="preview-status-trigger"
      aria-label={DESKTOP_LINKS.REPORT_BUG_LABEL}
      title={DESKTOP_LINKS.REPORT_BUG_LABEL}
      onClick={() => void window.desktopLinks?.reportBug().catch(() => false)}
    >
      <GithubLogo size={13} aria-hidden="true" />
    </Button>
  );
}

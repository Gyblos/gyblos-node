import { SITE_LINKS } from '../lib/config';
import { requestTimeZone } from '../lib/request-time-zone';
import { zoneLabel } from '../lib/time-zone';
import { LiveRefresh } from './live-refresh';
import { WRAP } from './page-frame';
import { TimeZoneControl } from './time-zone-control';

const LINKS = [
  { label: 'Gyblos', href: SITE_LINKS.site },
  { label: 'Docs', href: SITE_LINKS.docs },
  { label: 'Paper', href: SITE_LINKS.paper },
  { label: 'GitHub', href: SITE_LINKS.github },
  { label: 'X', href: SITE_LINKS.x },
  { label: 'llms.txt', href: '/llms.txt' },
] as const;

export async function SiteFooter() {
  const { preference, format } = await requestTimeZone();
  const now = Date.now();
  return (
    <footer className="border-t border-line text-xs text-dim">
      <div
        className={`${WRAP} flex flex-wrap items-center gap-x-4 gap-y-2 pt-[18px] pb-[22px]`}
      >
        <LiveRefresh updatedAt={now} zone={format.zone} />
        <TimeZoneControl
          preference={preference}
          label={zoneLabel(format, now)}
        />
        <nav aria-label="Gyblos" className="flex flex-wrap gap-x-4 md:ml-auto">
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="py-1 transition-colors duration-150 hover:text-ink"
            >
              {link.label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}

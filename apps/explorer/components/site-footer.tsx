import { SITE_LINKS } from '../lib/config';
import { requestTimeZone } from '../lib/request-time-zone';
import { zoneLabel } from '../lib/time-zone';
import { Icon } from './board/icon';
import { RepeatedBrandMark } from './brand-mark';
import { DocsIcon, GithubIcon, LlmsIcon, PaperIcon, XIcon } from './icons';
import { LiveRefresh } from './live-refresh';
import { WRAP } from './page-frame';
import { TimeZoneControl } from './time-zone-control';

const LINKS = [
  {
    label: 'Gyblos',
    href: SITE_LINKS.site,
    mark: <RepeatedBrandMark className="size-4 shrink-0 text-mark" />,
  },
  { label: 'Docs', href: SITE_LINKS.docs, mark: <Icon icon={DocsIcon} /> },
  { label: 'Paper', href: SITE_LINKS.paper, mark: <Icon icon={PaperIcon} /> },
  { label: 'llms.txt', href: '/llms.txt', mark: <Icon icon={LlmsIcon} /> },
];
const PROFILES = [
  { label: 'GitHub', href: SITE_LINKS.github, icon: GithubIcon },
  { label: 'X', href: SITE_LINKS.x, icon: XIcon },
];
const LINK = 'transition-colors duration-150 hover:text-ink';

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
        <nav
          aria-label="Gyblos"
          className="flex flex-wrap items-center gap-x-3.5 md:ml-auto md:gap-x-4"
        >
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex items-center gap-1.5 py-1 ${LINK}`}
            >
              {link.mark}
              {link.label}
            </a>
          ))}
          <span className="-mr-2 inline-flex pointer-fine:-mr-1 pointer-fine:gap-1">
            {PROFILES.map(({ label, href, icon }) => (
              <a
                key={href}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={label}
                className={`grid size-8 place-items-center pointer-fine:size-6 ${LINK}`}
              >
                <Icon icon={icon} className="size-4" />
              </a>
            ))}
          </span>
        </nav>
      </div>
    </footer>
  );
}

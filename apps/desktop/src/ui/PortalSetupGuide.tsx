import { CloudArrowUp, Globe, Key, ShareNetwork } from '@phosphor-icons/react';

import { PORTAL_GUIDE_URL } from '../constants';
import { REMOTE_ACCESS_ACTION } from '../remote-access-model';
import { FormField, FormInput } from './Form';
import { SHARING_COPY } from './portal-sharing-copy';

export function PortalDocsLink() {
  return (
    <a
      href={PORTAL_GUIDE_URL}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void window.desktopRemoteAccess?.run({
          action: REMOTE_ACCESS_ACTION.OPEN_GUIDE,
        });
      }}
    >
      Learn more in the portal guide
    </a>
  );
}
export function SharingOnboarding() {
  return (
    <div className="portal-onboarding">
      <p>
        {SHARING_COPY.exposure} {SHARING_COPY.provider}
      </p>
      <p className="ui-help-text">
        <PortalDocsLink />
      </p>
    </div>
  );
}
export function PortalSetupInput({
  id,
  label,
  value,
  type = 'text',
  placeholder,
  help,
  error,
  disabled,
  maxLength,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  value: string;
  type?: 'text' | 'password';
  placeholder?: string;
  help: string;
  error?: string;
  disabled?: boolean;
  maxLength?: number;
  onChange(value: string): void;
  onBlur(): void;
}) {
  const noteId = id + '-note';
  return (
    <FormField htmlFor={id} label={label}>
      <FormInput
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        maxLength={maxLength}
        aria-invalid={!!error || undefined}
        aria-describedby={noteId}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      <small
        id={noteId}
        className="modal-note"
        role={error ? 'alert' : undefined}
      >
        {error ?? help}
      </small>
    </FormField>
  );
}
export function PortalSetupSteps() {
  return (
    <section
      className="preview-tool-guide portal-guide"
      aria-labelledby="portal-cloudflare-guide"
    >
      <header>
        <span className="preview-tool-logo" aria-hidden="true">
          <CloudArrowUp size={22} />
        </span>
        <div>
          <h3 id="portal-cloudflare-guide">Set up Cloudflare once</h3>
          <small>
            A named tunnel is required because quick tunnels cannot stream
            coding-tool answers.
          </small>
        </div>
      </header>
      <ol className="preview-steps" aria-label="Cloudflare tunnel setup steps">
        <li>
          <span aria-hidden="true">
            <Globe size={14} />
          </span>
          <div>
            <strong>Use a domain on Cloudflare</strong>
            <small>
              Sign in to the Cloudflare dashboard with a domain you control.
            </small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <CloudArrowUp size={14} />
          </span>
          <div>
            <strong>Create a named tunnel</strong>
            <small>Choose a remotely managed tunnel for that domain.</small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <ShareNetwork size={14} />
          </span>
          <div>
            <strong>Publish the hostname</strong>
            <small>
              Point it at the HTTP service <code>http://127.0.0.1:4034</code>,
              the desktop portal port.
            </small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <Key size={14} />
          </span>
          <div>
            <strong>Copy the connector token once</strong>
            <small>
              Paste only the token below. Gyblos keeps it private on this
              computer.
            </small>
          </div>
        </li>
      </ol>
    </section>
  );
}

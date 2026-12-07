import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function sharingSource() {
  const files = await Promise.all(
    [
      'apps/desktop/src/ui/PortalSharing.tsx',
      'apps/desktop/src/ui/PortalSetup.tsx',
      'apps/desktop/src/ui/PortalSetupGuide.tsx',
      'apps/desktop/src/ui/portal-sharing-copy.ts',
    ].map((file) => readFile(file, 'utf8')),
  );
  return files.join('\n');
}

void test('the first-use setup collects the Cloudflare pair with inline validation and guidance', async () => {
  const source = (await sharingSource()).replace(/\s+/g, ' ');
  for (const copy of [
    'Set up Cloudflare once',
    'A named tunnel is required because quick tunnels cannot stream coding-tool answers.',
    'Use a domain on Cloudflare',
    'Create a named tunnel',
    'Publish the hostname',
    'http://127.0.0.1:4034',
    'Copy the connector token once',
    'Enter the public HTTPS origin.',
    'Use a bare HTTPS origin, without a path or trailing slash.',
    'Paste the connector token.',
    'Paste only the connector token, without spaces or extra text.',
  ])
    assert.ok(source.includes(copy), copy);
  assert.match(source, /parseRemotePublicUrl\(urlValue\)/);
  assert.match(source, /parseRemoteAccessToken\(tokenValue\)/);
  assert.match(source, /aria-invalid=\{!!error \|\| undefined\}/);
  assert.match(source, /role=\{error \? 'alert' : undefined\}/);
});

void test('setup submits the pair only to enable or retry and clears the token before starting', async () => {
  const source = await sharingSource();
  assert.match(
    source,
    /state === REMOTE_ACCESS_STATE\.ERROR[\s\S]*?REMOTE_ACCESS_ACTION\.RETRY[\s\S]*?REMOTE_ACCESS_ACTION\.ENABLE/,
  );
  const start = source.indexOf('const finish = () => {');
  const end = source.indexOf('const form = (', start);
  assert.ok(start >= 0 && end > start, 'finish implementation exists');
  const finish = source.slice(start, end);
  assert.match(finish, /if \(publicUrl\) input\.publicUrl = publicUrl;/);
  assert.match(finish, /if \(token\) input\.token = token;/);
  assert.ok(
    finish.indexOf("setToken('');") >= 0 &&
      finish.indexOf("setToken('');") < finish.indexOf('remote.run'),
    'the token leaves renderer state before the start request',
  );
  assert.match(finish, /void remote\.run\(startAction, input\)/);
});

void test('the configured flow keeps one switch and offers partial rotation only while editable', async () => {
  const source = (await sharingSource()).replace(/\s+/g, ' ');
  assert.match(source, /remote\.status\?\.configured === false/);
  for (const copy of [
    'Cloudflare tunnel',
    'The token and public URL are saved together on this computer. The token is never shown.',
    'Update setup',
    'Stop sharing before replacing the tunnel token or URL.',
    'Leave a field empty to keep its saved value. The replacement pair is written together when sharing starts.',
    'Enter a replacement public URL or connector token, or cancel.',
    'Review update',
    'Update setup and share?',
    'Update and start sharing',
  ])
    assert.ok(source.includes(copy), copy);
});

void test('the sharing surface uses the approved compressed copy and portal guide link', async () => {
  const source = await sharingSource();
  for (const copy of [
    'The public address is reachable from the internet while sharing is on.',
    'Cloudflare can technically see this traffic, including API keys.',
    'Learn more in the portal guide',
  ])
    assert.ok(source.includes(copy), copy);
  const constants = await readFile('apps/desktop/src/constants.ts', 'utf8');
  assert.ok(
    constants.includes(
      "PORTAL_GUIDE_URL = 'https://docs.gyblos.com/en/buyers/portal'",
    ),
  );
  assert.match(source, /PORTAL_GUIDE_URL/);
  assert.doesNotMatch(
    source,
    /Cost<\/strong>|Exposure<\/strong>|Privacy<\/strong>|Turning sharing on asks/,
  );
});

void test('the setup layout keeps the approved wide and narrow geometry', async () => {
  const css = await readFile('apps/desktop/src/ui/desktop-design.css', 'utf8');
  assert.match(
    css,
    /\.portal-setup-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1\.1fr\) minmax\(280px, 0\.9fr\)/,
  );
  assert.match(
    css,
    /\.portal-setup\[data-update='true'\]\s*\{[^}]*max-width:\s*560px/,
  );
  assert.match(css, /\.portal-setup-summary/);
  assert.match(
    css,
    /@media \(max-width: 900px\)[\s\S]*?\.portal-setup-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
  );
  assert.match(
    css,
    /@media \(max-width: 700px\)[\s\S]*?\.portal-setup-form\s*\{[^}]*padding:\s*16px/,
  );
});

void test('an unconfigured startup error explains the failure and returns to setup without a dead retry', async () => {
  const source = (await sharingSource()).replace(/\s+/g, ' ');
  assert.match(
    source,
    /state === REMOTE_ACCESS_STATE\.ERROR &&\s*\(?\s*<SharingError/,
  );
  const errorStart = source.indexOf('function SharingError');
  const errorEnd = source.indexOf('function SharingMissing', errorStart);
  const error = source.slice(errorStart, errorEnd);
  assert.match(error, /saved pair/);
  assert.ok(
    error.includes('The setup was not saved') ||
      error.includes('setup was not saved'),
    'unconfigured failure explains that setup was not saved',
  );
  assert.match(error, /configured[\s\S]*?Try again/);
  assert.doesNotMatch(
    error,
    /!configured[\s\S]{0,240}REMOTE_ACCESS_ACTION\.RETRY/,
  );
});

void test('the feature gates are behavioral rather than source text alone', async () => {
  const { desktopPortalRegistration } =
    await import('@gyblos/desktop/feature-flags');
  let registrations = 0;
  const register = () => {
    registrations++;
    return { registered: true };
  };
  assert.equal(desktopPortalRegistration(false, register), null);
  assert.equal(registrations, 0);
  assert.deepEqual(desktopPortalRegistration(true, register), {
    registered: true,
  });
  assert.equal(registrations, 1);
  const { portalModeOptions } = await import('@gyblos/desktop/portal-mode');
  assert.deepEqual(portalModeOptions(false), []);
  assert.deepEqual(portalModeOptions(true), ['solo', 'portal']);
});

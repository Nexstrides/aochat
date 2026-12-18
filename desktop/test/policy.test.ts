import { describe, expect, it } from 'vitest';
import { browserUserAgent, canOpenExternally, decideWindowOpen, isAccountId, isAppPage, needsRealIdentity, parseTitle, readTrace, sharedLogin } from '../src/policy';

describe('unread counts from page titles', () => {
  it.each([
    ['(3) WhatsApp', 3, false],
    ['WhatsApp', 0, false],
    ['\u200e(12) Discord | #general | Makers', 12, false],
    ['• Discord | #general | Makers', 0, true],
    ['Discord | #room (2) | Makers', 0, false],
    ['general (Channel) - Acme - 2 new items - Slack', 2, false],
    ['* general (Channel) - Acme - Slack', 0, true],
    ['Telegram (4)', 4, false],
    ['1 notification', 1, false],
    ['27 new messages', 27, false],
    ['', 0, false],
  ])('%s', (title, count, attention) => {
    expect(parseTitle(title, { platform: title.startsWith('Telegram') ? 'telegram' : 'whatsapp' })).toEqual({ count, attention });
  });

  it.each([
    ['gmail', 'Inbox (1,204) - ada@example.com - Gmail', 'https://mail.google.com/mail/u/0/#inbox', 1204],
    ['gmail', 'Posteingang (3) - ada@example.com - Gmail', 'https://mail.google.com/mail/u/0/#inbox', 3],
    ['gmail', 'Inbox - ada@example.com - Gmail', 'https://mail.google.com/mail/u/0/#inbox', 0],
    // An open mail or another folder says nothing about the inbox.
    ['gmail', 'Lunch (12) - ada@example.com - Gmail', 'https://mail.google.com/mail/u/0/#inbox/FMfc', null],
    ['gmail', 'Lunch? - ada@example.com - Gmail', 'https://mail.google.com/mail/u/0/#inbox/FMfc', null],
    ['gmail', 'Gmail', 'https://mail.google.com/mail/', null],
    ['proton', '(7) Inbox | ada@proton.me | Proton Mail', 'https://mail.proton.me/u/0/inbox', 7],
    ['yahoo', '(245 unread) - ada@yahoo.com - Yahoo Mail', 'https://mail.yahoo.com/d/folders/1', 245],
    ['teams', '(2) Chat | Ada | Microsoft Teams', 'https://teams.microsoft.com/v2/', 2],
  ] as const)('%s: %s', (platform, title, url, count) => {
    expect(parseTitle(title, { platform }, url)?.count ?? null).toBe(count);
  });
});

describe('links opened by web apps', () => {
  it.each([
    ['whatsapp', 'https://example.com/a', 'foreground-tab', 'external'],
    ['whatsapp', 'mailto:ada@example.com', 'foreground-tab', 'external'],
    ['whatsapp', 'file:///C:/Windows/System32/calc.exe', 'foreground-tab', 'deny'],
    ['whatsapp', 'ms-settings:privacy', 'foreground-tab', 'deny'],
    ['whatsapp', 'javascript:alert(1)', 'new-window', 'deny'],
    ['slack', 'https://app.slack.com/client/T1/C1', 'foreground-tab', 'same-view'],
    ['slack', 'https://acme.slack.com/ssb/redirect', 'foreground-tab', 'same-view'],
    ['slack', 'https://slack.com/help/articles/1', 'foreground-tab', 'external'],
    ['slack', 'https://accounts.google.com/o/oauth2', 'new-window', 'popup'],
    ['slack', 'about:blank', 'new-window', 'popup'],
    ['discord', 'https://discord.com/channels/1/2', 'foreground-tab', 'same-view'],
    ['discord', 'https://discord.com/terms', 'foreground-tab', 'external'],
    ['discord', 'https://discord.com.evil.example/channels/1', 'foreground-tab', 'external'],
    ['messenger', 'https://www.facebook.com/messages/t/1', 'foreground-tab', 'same-view'],
    ['messenger', 'https://www.facebook.com/some.page/posts/1', 'foreground-tab', 'external'],
    ['gmail', 'https://mail.google.com/mail/u/0/?view=cm', 'new-window', 'popup'],
    ['gmail', 'https://www.google.com/url?q=https://example.com', 'foreground-tab', 'external'],
  ] as const)('%s %s (%s) → %s', (platform, url, disposition, expected) => {
    expect(decideWindowOpen({ platform }, url, disposition)).toBe(expected);
  });

  it('recognises only the real app over HTTPS', () => {
    expect(isAppPage({ platform: 'telegram' }, 'https://web.telegram.org/a/')).toBe(true);
    expect(isAppPage({ platform: 'telegram' }, 'http://web.telegram.org/a/')).toBe(false);
    expect(isAppPage({ platform: 'telegram' }, 'https://web.telegram.org.evil.example/')).toBe(false);
    expect(isAppPage({ platform: 'demo' }, 'https://web.telegram.org/a/')).toBe(false);
    expect(canOpenExternally('not a url')).toBe(false);
  });

  it('limits a custom website to its own host', () => {
    const site = { platform: 'website', webUrl: 'https://www.example.com/inbox' } as const;
    expect(isAppPage(site, 'https://example.com/mail')).toBe(true);
    expect(isAppPage(site, 'https://login.example.com/')).toBe(true);
    expect(isAppPage(site, 'https://example.com.evil.example/')).toBe(false);
    expect(isAppPage({ platform: 'website', webUrl: 'http://example.com' }, 'http://example.com/')).toBe(false);
    expect(isAppPage({ platform: 'website' }, 'https://example.com/')).toBe(false);
  });

  it('shows its real identity to Google sign-in only', () => {
    expect(needsRealIdentity('https://accounts.google.com/o/oauth2/v2/auth')).toBe(true);
    expect(needsRealIdentity('https://accounts.google.com.evil.example/')).toBe(false);
    expect(needsRealIdentity('https://app.slack.com/')).toBe(false);
  });
});

describe('identity', () => {
  it('drops product tokens and keeps the Chromium version', () => {
    expect(
      browserUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) @aochat/desktop/0.1.0 AOChat/0.1.0 Chrome/150.0.1.2 Electron/44.11.6 Safari/537.36',
      ),
    ).toMatch(/^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/150\.0\.1\.2 Safari\/537\.36$/);
  });

  it('accepts only server-made account ids', () => {
    expect(isAccountId('3f2b8c1e-9a4d-4c55-8f6b-0d1e2f3a4b5c')).toBe(true);
    for (const bad of ['../../etc', '', 'a/b', null, 42]) expect(isAccountId(bad)).toBe(false);
  });
});

describe('answering a proxy that does not say which account it asks for', () => {
  const ana = ['ana', 'secret'] as const;
  it('answers when every account it could mean has the same sign-in, as on the default proxy', () => {
    expect(sharedLogin([ana])).toEqual(['ana', 'secret']);
    expect(sharedLogin([ana, ['ana', 'secret'], ana])).toEqual(['ana', 'secret']);
  });
  it('does not guess between accounts with different sign-ins', () => {
    expect(sharedLogin([ana, ['ana', 'other']])).toBeNull();
    expect(sharedLogin([ana, ['bo', 'secret']])).toBeNull();
    expect(sharedLogin([ana, null])).toBeNull();
  });
  it('does not answer for nobody', () => {
    expect(sharedLogin([])).toBeNull();
    expect(sharedLogin([null])).toBeNull();
  });
});

describe('reading the answer of the address check page', () => {
  it('finds the address and the country', () => {
    const text = 'fl=1f1\nh=www.cloudflare.com\nip=203.0.113.7\nts=1797574828.1\nvisit_scheme=https\nloc=DE\ntls=TLSv1.3\n';
    expect(readTrace(text)).toEqual({ ip: '203.0.113.7', country: 'DE' });
    expect(readTrace('ip=2001:db8::1\nloc=US')).toEqual({ ip: '2001:db8::1', country: 'US' });
  });

  it('gives no address for a page that is not the check page', () => {
    expect(readTrace('<html><body>Proxy login</body></html>')).toEqual({ ip: null, country: null });
    expect(readTrace('ip=<script>\nloc=DE')).toEqual({ ip: null, country: null });
    expect(readTrace('')).toEqual({ ip: null, country: null });
  });

  it('leaves out a country it cannot name', () => {
    expect(readTrace('ip=198.51.100.2\nloc=T1')).toEqual({ ip: '198.51.100.2', country: null });
  });
});

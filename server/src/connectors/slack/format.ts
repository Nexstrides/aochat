/**
 * Convert Slack mrkdwn markup into plain text:
 * <@U123> mentions, <#C123|name> channels, <url|label> links and HTML entities.
 */
export function slackToText(
  text: string,
  lookup: { user(id: string): string | undefined; channel(id: string): string | undefined },
): string {
  return text
    .replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id: string, label?: string) => `@${label ?? lookup.user(id) ?? id}`)
    .replace(/<#([A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id: string, name?: string) => `#${name || lookup.channel(id) || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `@${name ?? 'group'}`)
    .replace(/<!date\^\d+\^[^|>]*\|([^>]*)>/g, '$1')
    .replace(/<mailto:([^|>]+)(?:\|([^>]+))?>/g, (_, addr: string, label?: string) => label ?? addr)
    .replace(/<((?:https?|ftp):[^|>]+)\|([^>]+)>/g, (_, url: string, label: string) => (label === url ? url : `${label} (${url})`))
    .replace(/<((?:https?|ftp):[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** User ids referenced by mentions in a message, for prefetching names. */
export function mentionedUsers(text: string): string[] {
  return [...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]+)?>/g)].map((m) => m[1]!);
}

/** "mpdm-alice--bob--carol-1" to "alice, bob, carol". */
export function mpimTitle(name: string): string {
  return name
    .replace(/^mpdm-/, '')
    .replace(/-\d+$/, '')
    .split('--')
    .join(', ');
}

export function tsToMs(ts: string): number {
  return Math.round(Number.parseFloat(ts) * 1000);
}

import { WEB_APPS, type ChatType, type Platform } from '@aochat/shared';

export interface WebMessage {
  chatTitle: string;
  type: ChatType;
  senderName: string;
  text: string;
}

const clean = (s: string) => s.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();

/**
 * Discord's "Ada (#general, My Server)" or "Ada (#general)". The same as matching
 * /^(.+) \((#[^,)]+)(?:, (.+))?\)$/, but read from the right in one pass, because a
 * regular expression like that can take very long on a long, crafted title.
 */
export function discordTitle(title: string): { sender: string; channel: string; server?: string } | null {
  const end = title.length - 1;
  if (end < 4 || title[end] !== ')') return null;
  // The first "," or ")" after the "#" at i + 2, if there is one before the last ")".
  let next = end;
  for (let i = end - 3; i >= 1; i--) {
    const c = title[i + 3];
    if (i + 3 < end && (c === ',' || c === ')')) next = i + 3;
    if (title[i] !== ' ' || title[i + 1] !== '(' || title[i + 2] !== '#' || next === i + 3) continue;
    const found = { sender: title.slice(0, i), channel: title.slice(i + 2, next) };
    if (next === end) return found;
    if (title[next] === ',' && title[next + 1] === ' ' && next + 2 < end) return { ...found, server: title.slice(next + 2, end) };
  }
  return null;
}

/**
 * Work out the chat, sender and text from a web app's notification. Each app
 * words its notifications differently; anything unrecognised falls back to
 * "the title is the chat", which is correct for direct messages everywhere.
 */
export function parseWebNotification(platform: Platform, rawTitle: string, rawBody: string): WebMessage {
  const title = clean(rawTitle).replace(/\s+/g, ' ') || 'New message';
  const text = clean(rawBody);

  // Mail: the title is who wrote it. "Re: lunch" in the subject is not a sender.
  if (WEB_APPS[platform]?.kind === 'mail') {
    const from = /^(?:New (?:mail|message|email) from|From:?) (.+)$/i.exec(title)?.[1] ?? title;
    return { chatTitle: from, type: 'private', senderName: from, text };
  }

  if (platform === 'discord') {
    const m = discordTitle(title);
    if (m) return { chatTitle: m.server ? `${m.channel} · ${m.server}` : m.channel, type: 'group', senderName: m.sender, text };
  }

  let chatTitle = title;
  if (platform === 'slack') {
    // "New message from Ada", "New message in #general", "[Team] in #general"
    const m = /^(?:New message|\[[^\]]+\]) (?:from|in) (.+)$/i.exec(title);
    if (m) chatTitle = m[1]!;
  }

  // Group messages put the sender in front of the text: "Ada: hello".
  const sender = /^~?\s*([^:\n]{1,60}): ([\s\S]+)$/.exec(text);
  if (chatTitle.startsWith('#') || (sender && platform !== 'discord')) {
    return {
      chatTitle,
      type: 'group',
      senderName: sender?.[1]?.trim() ?? chatTitle,
      text: sender?.[2] ?? text,
    };
  }
  return { chatTitle, type: 'private', senderName: chatTitle, text };
}

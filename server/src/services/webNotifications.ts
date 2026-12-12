import { WEB_APPS, type ChatType, type Platform } from '@aochat/shared';

export interface WebMessage {
  chatTitle: string;
  type: ChatType;
  senderName: string;
  text: string;
}

const clean = (s: string) => s.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();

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
    // "Ada (#general, My Server)"
    const m = /^(.+) \((#[^,)]+)(?:, (.+))?\)$/.exec(title);
    if (m) return { chatTitle: m[3] ? `${m[2]} · ${m[3]}` : m[2]!, type: 'group', senderName: m[1]!, text };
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

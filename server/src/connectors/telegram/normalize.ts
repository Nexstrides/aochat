import type { ChatType, MediaDTO } from '@aochat/shared';
import { Api, utils } from 'telegram';
import type { Entity } from 'telegram/define.js';
import type { NormalizedChat, NormalizedMessage } from '../types.js';

/** Files above this size are listed but not proxied through the server. */
export const MAX_PROXY_BYTES = 50 * 1024 * 1024;

export function displayName(entity: Entity | undefined | null): string {
  if (!entity) return 'Unknown';
  if (entity instanceof Api.User && entity.deleted) return 'Deleted Account';
  const name = utils.getDisplayName(entity);
  return name || 'Unknown';
}

export function chatTypeOf(entity: Entity | undefined | null): ChatType {
  if (entity instanceof Api.User) return entity.bot ? 'bot' : 'private';
  if (entity instanceof Api.Channel) return entity.megagroup || entity.gigagroup ? 'group' : 'channel';
  if (entity instanceof Api.ChannelForbidden) return entity.megagroup ? 'group' : 'channel';
  return 'group';
}

export function hasPhoto(entity: Entity | undefined | null): boolean {
  if (!entity || !('photo' in entity) || !entity.photo) return false;
  const photo = entity.photo as { className?: string };
  return photo.className !== 'UserProfilePhotoEmpty' && photo.className !== 'ChatPhotoEmpty';
}

export function canSendTo(entity: Entity | undefined | null): boolean {
  if (!entity) return true;
  if (entity instanceof Api.ChatForbidden || entity instanceof Api.ChannelForbidden) return false;
  if (entity instanceof Api.Chat) return !entity.left && !entity.deactivated;
  if (entity instanceof Api.Channel) {
    if (entity.left) return false;
    if (entity.megagroup || entity.gigagroup) {
      if (entity.creator || entity.adminRights) return true;
      return !entity.bannedRights?.sendMessages && !entity.defaultBannedRights?.sendMessages;
    }
    return Boolean(entity.creator || entity.adminRights?.postMessages);
  }
  if (entity instanceof Api.User) return !entity.deleted;
  return true;
}

export function normalizeChat(externalId: string, entity: Entity | undefined | null): NormalizedChat {
  return {
    externalId,
    title: displayName(entity),
    type: chatTypeOf(entity),
    hasAvatar: hasPhoto(entity),
    canSend: canSendTo(entity),
  };
}

function toNumber(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const n = Number(typeof value === 'object' ? String(value) : value);
  return Number.isFinite(n) ? n : null;
}

export function mediaOf(msg: Api.Message): MediaDTO | null {
  const media = msg.media;
  if (!media || media instanceof Api.MessageMediaEmpty || media instanceof Api.MessageMediaWebPage) return null;
  const file = msg.file;
  const size = toNumber(file?.size);
  const proxyable = size === null || size <= MAX_PROXY_BYTES;
  const base = { mime: file?.mimeType ?? null, size, name: (file?.name as string | undefined) ?? null };

  if (msg.photo) return { kind: 'photo', mime: 'image/jpeg', size, name: null, downloadable: true };
  if (msg.sticker) return { ...base, kind: 'sticker', downloadable: proxyable };
  if (msg.gif) return { ...base, kind: 'gif', downloadable: proxyable };
  if (msg.voice) return { ...base, kind: 'voice', downloadable: proxyable };
  if (msg.videoNote || msg.video) return { ...base, kind: 'video', downloadable: proxyable };
  if (msg.audio) return { ...base, kind: 'audio', downloadable: proxyable };
  if (msg.document) return { ...base, kind: 'file', downloadable: proxyable };
  if (
    media instanceof Api.MessageMediaGeo ||
    media instanceof Api.MessageMediaGeoLive ||
    media instanceof Api.MessageMediaVenue
  ) {
    const name = media instanceof Api.MessageMediaVenue ? media.title : null;
    return { kind: 'location', name, downloadable: false };
  }
  if (media instanceof Api.MessageMediaContact) {
    const name = [media.firstName, media.lastName].filter(Boolean).join(' ') || media.phoneNumber;
    return { kind: 'contact', name, downloadable: false };
  }
  if (media instanceof Api.MessageMediaPoll) {
    const q = media.poll.question as unknown;
    const name = typeof q === 'string' ? q : ((q as { text?: string })?.text ?? null);
    return { kind: 'poll', name, downloadable: false };
  }
  return { kind: 'other', downloadable: false };
}

function geoText(msg: Api.Message): string {
  const media = msg.media;
  const geo =
    media instanceof Api.MessageMediaGeo || media instanceof Api.MessageMediaGeoLive || media instanceof Api.MessageMediaVenue
      ? media.geo
      : null;
  if (geo instanceof Api.GeoPoint) return `https://maps.google.com/?q=${geo.lat},${geo.long}`;
  return '';
}

const ACTION_PHRASES: Record<string, string> = {
  MessageActionChatJoinedByLink: 'joined via invite link',
  MessageActionChatJoinedByRequest: 'joined the group',
  MessageActionChatEditPhoto: 'changed the group photo',
  MessageActionChatDeletePhoto: 'removed the group photo',
  MessageActionPinMessage: 'pinned a message',
  MessageActionScreenshotTaken: 'took a screenshot',
  MessageActionHistoryClear: 'cleared the history',
  MessageActionContactSignUp: 'joined Telegram',
  MessageActionChatMigrateTo: 'upgraded the group to a supergroup',
  MessageActionChannelMigrateFrom: 'upgraded the group to a supergroup',
  MessageActionGroupCall: 'started a voice chat',
  MessageActionSetMessagesTTL: 'changed the auto-delete timer',
};

export function serviceText(msg: Api.MessageService, sender: string): string {
  const action = msg.action;
  if (action instanceof Api.MessageActionChatCreate) return `${sender} created the group "${action.title}"`;
  if (action instanceof Api.MessageActionChannelCreate) return `Channel "${action.title}" created`;
  if (action instanceof Api.MessageActionChatEditTitle) return `${sender} renamed the group to "${action.title}"`;
  if (action instanceof Api.MessageActionChatAddUser) return `${sender} added ${action.users.length} member(s)`;
  if (action instanceof Api.MessageActionChatDeleteUser) {
    return String(action.userId) === String(msg.senderId) ? `${sender} left the group` : `${sender} removed a member`;
  }
  if (action instanceof Api.MessageActionPhoneCall) {
    const kind = action.video ? 'Video call' : 'Call';
    return action.duration ? `${kind} (${Math.round(action.duration / 60)} min)` : `${kind}`;
  }
  const phrase = ACTION_PHRASES[action.className];
  if (phrase) return `${sender} ${phrase}`;
  const words = action.className
    .replace(/^MessageAction/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return `${sender}: ${words}`;
}

export interface NormalizeContext {
  chatExternalId: string;
  /** Highest outgoing message id the other side has read. */
  readOutboxMaxId?: number;
}

export function normalizeMessage(raw: Api.Message | Api.MessageService, ctx: NormalizeContext): NormalizedMessage {
  const sender = raw.sender as Entity | undefined;
  const senderName = raw.out ? null : sender ? displayName(sender) : null;
  const base = {
    externalId: String(raw.id),
    chatExternalId: ctx.chatExternalId,
    senderId: raw.senderId ? raw.senderId.toString() : null,
    senderName,
    outgoing: Boolean(raw.out),
    timestamp: raw.date * 1000,
  };

  if (raw instanceof Api.MessageService) {
    return {
      ...base,
      text: serviceText(raw, raw.out ? 'You' : (senderName ?? 'Someone')),
      kind: 'service',
      status: 'sent',
    };
  }

  const msg = raw as Api.Message;
  const media = mediaOf(msg);
  let text = msg.message ?? '';
  if (!text && media?.kind === 'location') text = geoText(msg);
  const replyId = msg.replyTo instanceof Api.MessageReplyHeader ? msg.replyTo.replyToMsgId : undefined;
  const read = msg.out && ctx.readOutboxMaxId !== undefined && msg.id <= ctx.readOutboxMaxId;

  return {
    ...base,
    text,
    kind: 'text',
    media,
    editedAt: msg.editDate && !msg.editHide ? msg.editDate * 1000 : null,
    replyTo: replyId ? { externalId: String(replyId) } : null,
    status: read ? 'read' : 'sent',
  };
}

export function isMessageLike(m: unknown): m is Api.Message | Api.MessageService {
  return m instanceof Api.Message || m instanceof Api.MessageService;
}

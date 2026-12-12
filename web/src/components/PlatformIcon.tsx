import type { Platform } from '@aochat/shared';
import { BriefcaseBusiness, Globe, Hash, Mail, Sparkles, UsersRound, type LucideIcon } from 'lucide-react';
import {
  siDiscord,
  siElement,
  siGmail,
  siGooglechat,
  siGooglemessages,
  siIcloud,
  siInstagram,
  siMessenger,
  siProtonmail,
  siTelegram,
  siWhatsapp,
  siX,
  siZalo,
} from 'simple-icons';

export const PLATFORM_META: Record<Platform, { name: string; color: string }> = {
  telegram: { name: 'Telegram', color: '#229ED9' },
  discord: { name: 'Discord', color: '#5865F2' },
  slack: { name: 'Slack', color: '#4A154B' },
  whatsapp: { name: 'WhatsApp', color: '#25D366' },
  messenger: { name: 'Messenger', color: '#0866FF' },
  instagram: { name: 'Instagram', color: '#E4405F' },
  teams: { name: 'Microsoft Teams', color: '#5059C9' },
  googlechat: { name: 'Google Chat', color: '#34A853' },
  googlemessages: { name: 'Google Messages', color: '#1A73E8' },
  linkedin: { name: 'LinkedIn', color: '#0A66C2' },
  x: { name: 'X', color: '#000000' },
  zalo: { name: 'Zalo', color: '#0068FF' },
  element: { name: 'Element', color: '#0DBD8B' },
  gmail: { name: 'Gmail', color: '#EA4335' },
  outlook: { name: 'Outlook.com', color: '#0F6CBD' },
  outlookwork: { name: 'Outlook for work', color: '#0B4A8F' },
  yahoo: { name: 'Yahoo Mail', color: '#6001D2' },
  proton: { name: 'Proton Mail', color: '#6D4AFF' },
  icloud: { name: 'iCloud Mail', color: '#3693F3' },
  website: { name: 'Website', color: '#64748B' },
  demo: { name: 'Demo', color: '#8B5CF6' },
};

/** Brand glyphs from simple-icons (CC0). */
const GLYPHS: Partial<Record<Platform, string>> = {
  telegram: siTelegram.path,
  whatsapp: siWhatsapp.path,
  discord: siDiscord.path,
  messenger: siMessenger.path,
  instagram: siInstagram.path,
  googlechat: siGooglechat.path,
  googlemessages: siGooglemessages.path,
  x: siX.path,
  zalo: siZalo.path,
  element: siElement.path,
  gmail: siGmail.path,
  proton: siProtonmail.path,
  icloud: siIcloud.path,
};

/** Neutral symbols for brands whose mark is not available there. */
const SYMBOLS: Partial<Record<Platform, LucideIcon>> = {
  slack: Hash,
  teams: UsersRound,
  linkedin: BriefcaseBusiness,
  outlook: Mail,
  outlookwork: Mail,
  yahoo: Mail,
  website: Globe,
};

export function PlatformGlyph({ platform, size = 16, className = '' }: { platform: Platform; size?: number; className?: string }) {
  const path = GLYPHS[platform];
  if (path) {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} className={className} fill="currentColor" aria-hidden>
        <path d={path} />
      </svg>
    );
  }
  const Icon = SYMBOLS[platform] ?? Sparkles;
  return <Icon size={size} className={className} strokeWidth={2.5} aria-hidden />;
}

/** Small circular platform marker used on avatars and in lists. */
export function PlatformBadge({ platform, size = 16, className = '' }: { platform: Platform; size?: number; className?: string }) {
  const meta = PLATFORM_META[platform];
  return (
    <span
      title={meta.name}
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-white ${className}`}
      style={{ width: size, height: size, background: meta.color }}
    >
      <PlatformGlyph platform={platform} size={Math.round(size * 0.6)} />
    </span>
  );
}

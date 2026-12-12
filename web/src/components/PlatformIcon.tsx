import type { Platform } from '@aochat/shared';
import { BriefcaseBusiness, Globe, Mail, Sparkles, UsersRound, type LucideIcon } from 'lucide-react';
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

/** Slack's logo, one path for each of its colours. */
const SLACK: Array<[color: string, path: string]> = [
  ['#E01E5A', 'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z'],
  ['#36C5F0', 'M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z'],
  ['#2EB67D', 'M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z'],
  ['#ECB22E', 'M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z'],
];

/** Brand glyphs, from simple-icons (CC0) except Slack's. */
const GLYPHS: Partial<Record<Platform, string>> = {
  telegram: siTelegram.path,
  whatsapp: siWhatsapp.path,
  discord: siDiscord.path,
  slack: SLACK.map(([, path]) => path).join(''),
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

/** The app's logo in a circle that fills its parent: white on the brand colour, or on the colour the user chose. */
export function PlatformDisc({ platform, size, color }: { platform: Platform; size: number; color?: string | null }) {
  const colourful = platform === 'slack' && !color;
  return (
    <span
      className={`flex h-full w-full items-center justify-center rounded-full text-white ${colourful ? 'border border-slate-900/15 bg-white' : ''}`}
      style={colourful ? undefined : { background: color ?? PLATFORM_META[platform].color }}
    >
      {colourful ? (
        <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
          {SLACK.map(([fill, path]) => (
            <path key={fill} fill={fill} d={path} />
          ))}
        </svg>
      ) : (
        <PlatformGlyph platform={platform} size={size} />
      )}
    </span>
  );
}

/** Small circular platform marker used on avatars and in lists. */
export function PlatformBadge({ platform, size = 16, className = '' }: { platform: Platform; size?: number; className?: string }) {
  return (
    <span title={PLATFORM_META[platform].name} className={`inline-flex shrink-0 rounded-full ${className}`} style={{ width: size, height: size }}>
      <PlatformDisc platform={platform} size={Math.round(size * 0.6)} />
    </span>
  );
}

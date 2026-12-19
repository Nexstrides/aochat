import { hasProfilePicture, type AccountDTO } from '@aochat/shared';
import { useState } from 'react';
import { urls } from '../lib/api';
import { colorFor, initials } from '../lib/format';
import { PlatformBadge, PlatformDisc } from './PlatformIcon';

/** Profile pictures that did not load, per account and connection state: tried again once the account reconnects. */
const missing = new Set<string>();

/** An account's picture: its own profile picture or the chat app's logo, or whatever the user chose in its settings. */
export function AccountIcon({
  account,
  size = 40,
  label,
}: {
  account: Pick<AccountDTO, 'id' | 'kind' | 'status' | 'displayName' | 'platform' | 'color' | 'icon'>;
  size?: number;
  /** Short mark that tells accounts with the same logo apart. */
  label?: string;
}) {
  const { icon, platform, color, displayName } = account;
  const [, retry] = useState(0);
  // Small icons keep their marks mostly outside the picture, so all of it stays visible.
  const small = size < 40;
  const badge = small ? 14 : Math.round(size * 0.4);
  const corner = small ? '-right-1.5 -bottom-1.5' : '-right-0.5 -bottom-0.5';
  const logo = <PlatformDisc platform={platform} size={Math.round(size * 0.58)} color={color} />;
  const attempt = `${account.id}|${account.status}`;
  // The account's own picture, when it has one; the logo shows while it loads and when it has none.
  const ownPicture = icon.type === 'avatar' && hasProfilePicture(account) && !missing.has(attempt);
  let picture;
  if (ownPicture) {
    picture = (
      <span className="relative block h-full w-full">
        {logo}
        <img
          src={urls.accountAvatar(account.id)}
          alt=""
          className="absolute inset-0 h-full w-full rounded-full object-cover"
          draggable={false}
          onError={() => {
            missing.add(attempt);
            retry((n) => n + 1);
          }}
        />
      </span>
    );
  } else if (icon.type === 'image') {
    picture = <img src={icon.value} alt="" className="h-full w-full rounded-full object-cover" draggable={false} />;
  } else if (icon.type === 'emoji') {
    picture = (
      <span className="flex h-full w-full items-center justify-center rounded-full leading-none" style={{ background: color ?? '#e2e8f0', fontSize: size * 0.56 }}>
        {icon.value}
      </span>
    );
  } else if (icon.type === 'initials') {
    picture = (
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-semibold text-white"
        style={{ background: color ?? colorFor(displayName), fontSize: size * 0.38 }}
      >
        {initials(displayName)}
      </span>
    );
  } else {
    picture = logo;
  }
  const showsLogo = icon.type === 'app' || (icon.type === 'avatar' && !ownPicture);
  return (
    <span className="relative block shrink-0 select-none" style={{ width: size, height: size }} aria-hidden>
      {picture}
      {!showsLogo ? (
        <PlatformBadge platform={platform} size={badge} className={`absolute ${corner} ring-2 ring-[var(--badge-ring)]`} />
      ) : (
        label && (
          <span
            className={`absolute ${small ? '-right-2 -bottom-1.5' : '-right-1 -bottom-1'} flex items-center justify-center rounded-full bg-slate-600 px-[3px] font-bold text-white ring-2 ring-[var(--badge-ring)]`}
            style={{ minWidth: badge, height: badge, fontSize: Math.max(9, badge * 0.66) }}
          >
            {label}
          </span>
        )
      )}
    </span>
  );
}

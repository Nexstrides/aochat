import type { Platform } from '@aochat/shared';
import { useState } from 'react';
import { colorFor, initials } from '../lib/format';
import { PlatformBadge } from './PlatformIcon';

/** Image URLs that already failed, so lists do not keep re-requesting them. */
const failed = new Set<string>();

interface Props {
  name: string;
  src?: string | null;
  size?: number;
  platform?: Platform;
  color?: string | null;
  className?: string;
}

export function Avatar({ name, src, size = 40, platform, color, className = '' }: Props) {
  const [, force] = useState(0);
  const showImage = src && !failed.has(src);
  const badge = Math.max(14, Math.round(size * 0.4));
  return (
    <div className={`relative shrink-0 ${className}`} style={{ width: size, height: size }}>
      {showImage ? (
        <img
          src={src}
          alt=""
          className="h-full w-full rounded-full object-cover"
          loading="lazy"
          onError={() => {
            failed.add(src);
            force((n) => n + 1);
          }}
        />
      ) : (
        <div
          className="flex h-full w-full select-none items-center justify-center rounded-full font-semibold text-white"
          style={{ background: color ?? colorFor(name), fontSize: size * 0.38 }}
          aria-hidden
        >
          {initials(name)}
        </div>
      )}
      {platform && (
        <PlatformBadge
          platform={platform}
          size={badge}
          className="absolute -right-0.5 -bottom-0.5 ring-2 ring-[var(--badge-ring)]"
        />
      )}
    </div>
  );
}

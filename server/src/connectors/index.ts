import type { ApiPlatform } from '@aochat/shared';
import type { Config } from '../config.js';
import { demoDriver, type DemoOptions } from './demo/index.js';
import { discordDriver } from './discord/index.js';
import { slackDriver } from './slack/index.js';
import { telegramDriver } from './telegram/index.js';
import type { DriverRegistry, PlatformDriver } from './types.js';
import { whatsappDriver } from './whatsapp/index.js';

export const ALL_PLATFORMS: ApiPlatform[] = ['telegram', 'whatsapp', 'discord', 'slack'];

export interface RegistryOptions {
  telegram: Config['telegram'];
  /** Platforms to enable; defaults to all. */
  platforms?: ApiPlatform[];
  demo: boolean;
  demoOptions?: DemoOptions;
}

/** Every chat platform the server can talk to. Add new drivers here. */
export function createDriverRegistry(opts: RegistryOptions): DriverRegistry {
  const factories: Record<Exclude<ApiPlatform, 'demo'>, () => PlatformDriver> = {
    telegram: () => telegramDriver(opts.telegram),
    whatsapp: () => whatsappDriver(),
    discord: () => discordDriver(),
    slack: () => slackDriver(),
  };
  const enabled = new Set(opts.platforms ?? ALL_PLATFORMS);
  const registry: DriverRegistry = new Map();
  for (const platform of ALL_PLATFORMS) {
    if (enabled.has(platform)) registry.set(platform, factories[platform as Exclude<ApiPlatform, 'demo'>]());
  }
  if (opts.demo) registry.set('demo', demoDriver(opts.demoOptions));
  return registry;
}

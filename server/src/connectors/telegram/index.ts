import type { PlatformDriver } from '../types.js';
import type { TelegramApiConfig } from './client.js';
import { TelegramConnector } from './connector.js';
import { TelegramLoginFlow } from './login.js';

export function telegramDriver(api: TelegramApiConfig): PlatformDriver {
  return {
    info: {
      id: 'telegram',
      name: 'Telegram',
      color: '#229ED9',
      description: 'Sign in with your phone number. Connect as many Telegram accounts as you like.',
      multiAccount: true,
    },
    availability: () => ({ available: true }),
    createLoginFlow: (ctx) => new TelegramLoginFlow(api, ctx),
    createConnector: (ctx) => new TelegramConnector(ctx),
  };
}

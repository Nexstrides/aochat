import type { LoginField, LoginStep } from '@aochat/shared';
import { Api, TelegramClient } from 'telegram';
import { computeCheck } from 'telegram/Password.js';
import { StringSession } from 'telegram/sessions/index.js';
import type { LoginFlow, LoginFlowContext, LoginResult } from '../types.js';
import { createClient, rpcError, type TelegramApiConfig } from './client.js';
import { displayName } from './normalize.js';

type Stage = 'phone' | 'code' | 'password';

const PHONE_ERRORS: Record<string, string> = {
  PHONE_NUMBER_INVALID: 'That phone number is not valid. Include the country code, for example +44 7700 900123.',
  PHONE_NUMBER_BANNED: 'This phone number is banned from Telegram.',
  PHONE_NUMBER_FLOOD: 'Too many attempts for this number. Try again later.',
  PHONE_PASSWORD_FLOOD: 'Too many attempts. Try again later.',
  API_ID_INVALID: 'The API ID / API hash pair is not valid. Check them at my.telegram.org.',
  API_ID_PUBLISHED_FLOOD: 'This API ID was published somewhere and is blocked. Create a new one at my.telegram.org.',
};

const CODE_ERRORS: Record<string, string> = {
  PHONE_CODE_INVALID: 'That code is not correct. Check the latest code Telegram sent you.',
  PHONE_CODE_EMPTY: 'Enter the code Telegram sent you.',
};

function friendly(err: unknown, table: Record<string, string>): string {
  const code = rpcError(err);
  if (code && table[code]) return table[code]!;
  if (code?.startsWith('FLOOD_WAIT')) {
    const seconds = (err as { seconds?: number }).seconds;
    return `Telegram asks to wait ${seconds ? `${seconds} seconds` : 'a while'} before trying again.`;
  }
  return err instanceof Error ? err.message : String(err);
}

function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  return digits.startsWith('+') ? digits : `+${digits}`;
}

export class TelegramLoginFlow implements LoginFlow {
  private client: TelegramClient | null = null;
  private stage: Stage = 'phone';
  private apiId = 0;
  private apiHash = '';
  private phone = '';
  private phoneCodeHash = '';
  private codeViaApp = true;
  private passwordHint = '';

  constructor(
    private readonly api: TelegramApiConfig,
    private readonly ctx: LoginFlowContext,
  ) {}

  private get needsApiCredentials(): boolean {
    return !this.api.apiId || !this.api.apiHash;
  }

  private phoneStep(error?: string): LoginStep {
    const fields: LoginField[] = [];
    if (this.needsApiCredentials) {
      fields.push(
        {
          name: 'apiId',
          label: 'API ID',
          type: 'number',
          required: true,
          help: 'Create an app at https://my.telegram.org/apps to get an API ID and hash. Set TELEGRAM_API_ID / TELEGRAM_API_HASH on the server to skip this.',
          defaultValue: this.apiId ? String(this.apiId) : undefined,
        },
        { name: 'apiHash', label: 'API hash', type: 'password', required: true },
      );
    }
    fields.push({
      name: 'phone',
      label: 'Phone number',
      type: 'tel',
      placeholder: '+1 555 123 4567',
      required: true,
      defaultValue: this.phone || undefined,
      help: 'Use international format with the country code.',
    });
    return {
      kind: 'form',
      title: 'Connect Telegram',
      description: 'Telegram will send a login code to your Telegram app.',
      fields,
      submitLabel: 'Send code',
      error,
    };
  }

  private codeStep(error?: string): LoginStep {
    return {
      kind: 'form',
      title: 'Enter the login code',
      description: this.codeViaApp
        ? `We sent a code to your Telegram app for ${this.phone}. Open Telegram on another device to see it.`
        : `We sent a code by SMS to ${this.phone}.`,
      fields: [{ name: 'code', label: 'Login code', type: 'text', placeholder: '12345', required: true }],
      submitLabel: 'Verify',
      error,
    };
  }

  private passwordStep(error?: string): LoginStep {
    return {
      kind: 'form',
      title: 'Two-step verification',
      description: 'This account is protected with a cloud password.',
      fields: [
        {
          name: 'password',
          label: 'Password',
          type: 'password',
          required: true,
          help: this.passwordHint ? `Hint: ${this.passwordHint}` : undefined,
        },
      ],
      submitLabel: 'Sign in',
      error,
    };
  }

  async start(): Promise<LoginResult> {
    return { step: this.phoneStep() };
  }

  async submit(values: Record<string, string>): Promise<LoginResult> {
    switch (this.stage) {
      case 'phone':
        return this.submitPhone(values);
      case 'code':
        return this.submitCode(values);
      case 'password':
        return this.submitPassword(values);
    }
  }

  private async submitPhone(values: Record<string, string>): Promise<LoginResult> {
    if (this.needsApiCredentials) {
      this.apiId = Number.parseInt(values.apiId ?? '', 10);
      this.apiHash = (values.apiHash ?? '').trim();
      if (!this.apiId || !/^[a-f0-9]{32}$/i.test(this.apiHash)) {
        return { step: this.phoneStep('Enter a numeric API ID and the 32-character API hash from my.telegram.org.') };
      }
    } else {
      this.apiId = this.api.apiId!;
      this.apiHash = this.api.apiHash!;
    }
    this.phone = normalizePhone(values.phone ?? '');
    if (this.phone.length < 8) return { step: this.phoneStep('Enter your full phone number with country code.') };

    await this.disposeClient();
    this.client = createClient(new StringSession(''), this.apiId, this.apiHash);
    try {
      await this.client.connect();
      const sent = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, this.phone);
      this.phoneCodeHash = sent.phoneCodeHash;
      this.codeViaApp = sent.isCodeViaApp;
      this.stage = 'code';
      return { step: this.codeStep() };
    } catch (err) {
      this.ctx.logger.warn('sendCode failed', rpcError(err) ?? String(err));
      await this.disposeClient();
      return { step: this.phoneStep(friendly(err, PHONE_ERRORS)) };
    }
  }

  private async submitCode(values: Record<string, string>): Promise<LoginResult> {
    const code = (values.code ?? '').replace(/\D/g, '');
    if (!code) return { step: this.codeStep('Enter the code Telegram sent you.') };
    try {
      const result = await this.client!.invoke(
        new Api.auth.SignIn({ phoneNumber: this.phone, phoneCodeHash: this.phoneCodeHash, phoneCode: code }),
      );
      if (result instanceof Api.auth.AuthorizationSignUpRequired) {
        await this.disposeClient();
        return {
          step: {
            kind: 'failed',
            error: 'There is no Telegram account for this number yet. Create one in the Telegram app first.',
          },
        };
      }
      return this.finish();
    } catch (err) {
      const code = rpcError(err);
      if (code === 'SESSION_PASSWORD_NEEDED') {
        const pwd = await this.client!.invoke(new Api.account.GetPassword());
        this.passwordHint = pwd.hint ?? '';
        this.stage = 'password';
        return { step: this.passwordStep() };
      }
      if (code === 'PHONE_CODE_EXPIRED') {
        this.stage = 'phone';
        await this.disposeClient();
        return { step: this.phoneStep('That code expired. Request a new one.') };
      }
      return { step: this.codeStep(friendly(err, CODE_ERRORS)) };
    }
  }

  private async submitPassword(values: Record<string, string>): Promise<LoginResult> {
    const password = values.password ?? '';
    if (!password) return { step: this.passwordStep('Enter your password.') };
    try {
      const pwd = await this.client!.invoke(new Api.account.GetPassword());
      const check = await computeCheck(pwd, password);
      await this.client!.invoke(new Api.auth.CheckPassword({ password: check }));
      return this.finish();
    } catch (err) {
      if (rpcError(err) === 'PASSWORD_HASH_INVALID') return { step: this.passwordStep('Wrong password. Try again.') };
      return { step: this.passwordStep(friendly(err, {})) };
    }
  }

  private async finish(): Promise<LoginResult> {
    const client = this.client!;
    const me = await client.getMe();
    const session = (client.session as StringSession).save();
    await this.disposeClient();
    return {
      complete: {
        credentials: { apiId: this.apiId, apiHash: this.apiHash, session },
        profile: { externalId: me.id.toString(), name: displayName(me), username: me.username ?? null },
      },
    };
  }

  private async disposeClient(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) await client.destroy().catch(() => undefined);
  }

  async cancel(): Promise<void> {
    await this.disposeClient();
  }
}

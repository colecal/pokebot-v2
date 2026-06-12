import { execFile } from 'node:child_process';
import { Logger } from '@pokebot/observability';
import type { Store } from '@pokebot/persistence';

export type NotificationEvent =
  | 'product_matched'
  | 'in_stock'
  | 'price_drop'
  | 'added_to_cart'
  | 'order_completed'
  | 'blocked_by_policy'
  | 'human_action_required'
  | 'error'
  | 'retry_exhausted';

export type ChannelName = 'console' | 'desktop' | 'email' | 'discord';

export interface NotificationPayload {
  event: NotificationEvent;
  title: string;
  body: string;
  traceId?: string;
  url?: string;
  /** Stable key for idempotency; defaults to event+title. */
  dedupeKey?: string;
}

export interface NotificationChannel {
  readonly name: ChannelName;
  send(payload: NotificationPayload): Promise<void>;
}

export class ConsoleChannel implements NotificationChannel {
  readonly name = 'console' as const;
  constructor(private readonly logger: Logger) {}
  async send(p: NotificationPayload): Promise<void> {
    this.logger.info(`[NOTIFY] ${p.title}`, { event: p.event, body: p.body, url: p.url, trace_id: p.traceId });
  }
}

/** Uses notify-send when present (Linux desktops); silently no-ops otherwise. */
export class DesktopChannel implements NotificationChannel {
  readonly name = 'desktop' as const;
  async send(p: NotificationPayload): Promise<void> {
    await new Promise<void>((resolve) => {
      execFile('notify-send', [p.title, p.body], () => resolve());
    });
  }
}

/** Stub: records what WOULD be emailed. Swap in a real SMTP sender in production. */
export class EmailStubChannel implements NotificationChannel {
  readonly name = 'email' as const;
  readonly sent: NotificationPayload[] = [];
  constructor(private readonly logger: Logger, readonly to?: string) {}
  async send(p: NotificationPayload): Promise<void> {
    this.sent.push(p);
    this.logger.info('[EMAIL STUB] would send email', { to: this.to ?? '(unset)', subject: p.title, event: p.event });
  }
}

/** Stub: records the Discord webhook payload without performing network I/O. */
export class DiscordStubChannel implements NotificationChannel {
  readonly name = 'discord' as const;
  readonly sent: Array<{ webhookUrl: string; content: string }> = [];
  constructor(private readonly logger: Logger, readonly webhookUrl = 'https://discord.test/webhook-stub') {}
  async send(p: NotificationPayload): Promise<void> {
    const content = `**${p.title}**\n${p.body}${p.url ? `\n${p.url}` : ''}`;
    this.sent.push({ webhookUrl: this.webhookUrl, content });
    this.logger.info('[DISCORD STUB] would POST webhook', { event: p.event, title: p.title });
  }
}

/**
 * Fans a notification out to the requested channels, idempotently: each
 * (dedupeKey, channel) pair is delivered at most once, enforced via the
 * notifications table's UNIQUE constraint so it survives crashes.
 */
export class Notifier {
  private channels = new Map<ChannelName, NotificationChannel>();

  constructor(
    private readonly store: Store,
    private readonly logger: Logger,
  ) {}

  register(channel: NotificationChannel): void {
    this.channels.set(channel.name, channel);
  }

  async notify(channelNames: ChannelName[], payload: NotificationPayload): Promise<void> {
    const dedupeBase = payload.dedupeKey ?? `${payload.event}:${payload.title}`;
    for (const name of channelNames) {
      const channel = this.channels.get(name);
      if (!channel) continue;
      const fresh = this.store.recordNotification(`${dedupeBase}:${name}`, name, payload.event, payload, payload.traceId);
      if (!fresh) continue; // already delivered
      try {
        await channel.send(payload);
      } catch (err) {
        this.logger.warn('notification channel failed', { channel: name, error: String(err) });
      }
    }
  }
}

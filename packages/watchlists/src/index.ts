import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { ALL_MODES, type OperatingMode } from '@pokebot/policy-engine';

export const WatchlistItemSchema = z.object({
  id: z.string().min(1),
  product_name: z.string().min(1),
  keywords: z.array(z.string()).default([]),
  retailer_ids: z.array(z.string()).min(1),
  sku: z.string().optional(),
  product_url: z.string().url().optional(),
  max_price: z.number().positive(), // dollars
  max_quantity: z.number().int().positive().default(1),
  priority: z.number().int().min(1).max(10).default(5),
  mode: z.enum(ALL_MODES as [OperatingMode, ...OperatingMode[]]),
  notification_channels: z.array(z.enum(['console', 'desktop', 'email', 'discord'])).default(['console']),
  require_manual_review: z.boolean().default(false),
  spending_limit: z.number().positive(), // dollars
  cooldown_minutes: z.number().int().nonnegative().default(30),
});

export const WatchlistFileSchema = z.object({
  version: z.literal(1).default(1),
  items: z.array(WatchlistItemSchema).min(1),
  owned_store: z
    .object({
      domains: z.array(z.string()).default([]),
      proof_of_control: z.object({
        method: z.enum(['env_token', 'signed_config', 'admin_token']),
        env_var: z.string().default('POKEBOT_OWNED_STORE_TOKEN'),
        expected_token_sha256: z.string().optional(),
      }),
      production_payment_approved: z.boolean().default(false),
    })
    .optional(),
  approved_api: z
    .object({
      provider: z.string(),
      granted_scopes: z.array(z.string()).default([]),
    })
    .optional(),
});

export type WatchlistItem = z.infer<typeof WatchlistItemSchema>;
export type WatchlistFile = z.infer<typeof WatchlistFileSchema>;

export function parseWatchlist(content: string, format: 'yaml' | 'json'): WatchlistFile {
  const raw = format === 'yaml' ? parseYaml(content) : JSON.parse(content);
  return WatchlistFileSchema.parse(raw);
}

export function loadWatchlist(path: string): WatchlistFile {
  const format = path.endsWith('.json') ? 'json' : 'yaml';
  return parseWatchlist(readFileSync(path, 'utf8'), format);
}

/** Case-insensitive keyword match: every keyword must appear in the product name. */
export function matchesWatchlistItem(item: WatchlistItem, productName: string): boolean {
  const name = productName.toLowerCase();
  const keywords = item.keywords.length > 0 ? item.keywords : item.product_name.split(/\s+/);
  return keywords.every((k) => name.includes(k.toLowerCase()));
}

export const dollarsToCents = (d: number): number => Math.round(d * 100);

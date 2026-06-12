import { describe, expect, it } from 'vitest';
import { dollarsToCents, matchesWatchlistItem, parseWatchlist } from '@pokebot/watchlists';

const YAML = `
version: 1
items:
  - id: test-item
    product_name: Scarlet & Violet 151 Elite Trainer Box
    keywords: ["151", "elite trainer box"]
    retailer_ids: [mock_pokemall]
    max_price: 60
    max_quantity: 1
    priority: 1
    mode: sandbox_autonomous
    spending_limit: 120
`;

describe('watchlist parsing', () => {
  it('parses YAML with defaults applied', () => {
    const file = parseWatchlist(YAML, 'yaml');
    const item = file.items[0]!;
    expect(item.id).toBe('test-item');
    expect(item.notification_channels).toEqual(['console']);
    expect(item.require_manual_review).toBe(false);
    expect(item.cooldown_minutes).toBe(30);
  });

  it('parses JSON', () => {
    const json = JSON.stringify({
      version: 1,
      items: [
        {
          id: 'j1',
          product_name: 'Crown Zenith ETB',
          retailer_ids: ['target'],
          max_price: 50,
          mode: 'third_party_user_assisted',
          spending_limit: 50,
        },
      ],
    });
    const file = parseWatchlist(json, 'json');
    expect(file.items[0]!.mode).toBe('third_party_user_assisted');
  });

  it('rejects invalid modes', () => {
    expect(() => parseWatchlist(YAML.replace('sandbox_autonomous', 'yolo_mode'), 'yaml')).toThrow();
  });

  it('rejects missing spending limits', () => {
    expect(() => parseWatchlist(YAML.replace(/\s+spending_limit: 120/, ''), 'yaml')).toThrow();
  });
});

describe('watchlist matching', () => {
  const item = parseWatchlist(YAML, 'yaml').items[0]!;

  it('matches when all keywords appear (case-insensitive)', () => {
    expect(matchesWatchlistItem(item, 'Pokémon TCG: Scarlet & Violet 151 ELITE TRAINER BOX')).toBe(true);
  });

  it('does not match when a keyword is missing', () => {
    expect(matchesWatchlistItem(item, 'Pokémon TCG: 151 Booster Bundle')).toBe(false);
  });

  it('falls back to product_name tokens when keywords are empty', () => {
    const noKeywords = { ...item, keywords: [] };
    expect(matchesWatchlistItem(noKeywords, 'scarlet & violet 151 elite trainer box restock')).toBe(true);
  });
});

describe('money conversion', () => {
  it('converts dollars to integer cents', () => {
    expect(dollarsToCents(49.99)).toBe(4999);
    expect(dollarsToCents(60)).toBe(6000);
  });
});

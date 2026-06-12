export type MockAvailability = 'in_stock' | 'low_stock' | 'out_of_stock';

export interface MockProduct {
  id: string;
  name: string;
  sku: string;
  priceCents: number;
  availability: MockAvailability;
  /** Scenario hooks. */
  oosAfterAdd?: boolean;
  priceFlux?: [number, number];
  captchaGated?: boolean;
  queueGated?: boolean;
  malformed?: boolean;
}

export const MOCK_PRODUCTS: MockProduct[] = [
  {
    id: 'sv-151-etb',
    name: 'Pokémon TCG: Scarlet & Violet 151 Elite Trainer Box',
    sku: 'PKM-151-ETB',
    priceCents: 4999,
    availability: 'in_stock',
  },
  {
    id: 'crown-zenith-etb',
    name: 'Pokémon TCG: Crown Zenith Elite Trainer Box',
    sku: 'PKM-CZ-ETB',
    priceCents: 5999,
    availability: 'low_stock',
  },
  {
    id: 'op-charizard',
    name: 'Pokémon TCG: Obsidian Flames Charizard ex Premium Collection',
    sku: 'PKM-OF-CHAR',
    priceCents: 7999,
    availability: 'out_of_stock',
  },
  {
    id: 'expensive-upc',
    name: 'Pokémon TCG: Charizard Ultra-Premium Collection',
    sku: 'PKM-UPC-CHAR',
    priceCents: 49_999,
    availability: 'in_stock',
  },
  {
    id: 'oos-after-add',
    name: 'Pokémon TCG: Paldean Fates Booster Bundle',
    sku: 'PKM-PF-BB',
    priceCents: 2999,
    availability: 'in_stock',
    oosAfterAdd: true,
  },
  {
    id: 'price-flux',
    name: 'Pokémon TCG: Temporal Forces Booster Box',
    sku: 'PKM-TF-BOX',
    priceCents: 13_999,
    availability: 'in_stock',
    priceFlux: [13_999, 15_999],
  },
  {
    id: 'captcha-gated',
    name: 'Pokémon TCG: Van Gogh Pikachu Promo Card',
    sku: 'PKM-VG-PIKA',
    priceCents: 999,
    availability: 'in_stock',
    captchaGated: true,
  },
  {
    id: 'queue-gated',
    name: 'Pokémon TCG: Prismatic Evolutions Surprise Box',
    sku: 'PKM-PE-SB',
    priceCents: 5999,
    availability: 'in_stock',
    queueGated: true,
  },
  {
    id: 'malformed',
    name: 'Pokémon TCG: Mystery Listing (malformed data)',
    sku: 'PKM-BROKEN',
    priceCents: 0,
    availability: 'in_stock',
    malformed: true,
  },
];

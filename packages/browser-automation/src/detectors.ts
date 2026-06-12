import type { Page } from 'playwright';

/**
 * Page-state detectors used to decide when to PAUSE for a human. Detection is
 * always allowed (observational); acting on what is detected is what policy
 * gates. Selectors cover the local mock retailer plus common real-world
 * patterns (accessibility-first: roles, labels, well-known ids).
 */

export type PageObstacle =
  | 'captcha'
  | 'queue'
  | 'login'
  | 'payment'
  | 'final_order_button'
  | 'rate_limited'
  | 'none';

const CAPTCHA_HINTS = [
  '[data-mock-captcha]',
  'iframe[src*="captcha" i]',
  'iframe[title*="captcha" i]',
  '#captcha, .captcha, [id*="captcha" i]',
  'text=/verify you are human/i',
];

const QUEUE_HINTS = [
  '[data-mock-queue]',
  'text=/you are in line|waiting room|queue position/i',
  '#queue, .queue-page',
];

const LOGIN_HINTS = [
  '[data-mock-login]',
  'input[type="password"]',
  'form[action*="login" i]',
];

const PAYMENT_HINTS = [
  '[data-mock-payment]',
  'input[autocomplete="cc-number"]',
  'input[name*="card" i][name*="number" i]',
];

const FINAL_ORDER_HINTS = [
  '[data-mock-place-order]',
  'button:has-text("Place Order")',
  'button:has-text("Place your order")',
  'button:has-text("Buy Now")',
];

const RATE_LIMIT_HINTS = ['[data-mock-rate-limit]', 'text=/too many requests|rate limit/i'];

async function anyVisible(page: Page, selectors: string[]): Promise<boolean> {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if (await loc.isVisible({ timeout: 250 })) return true;
    } catch {
      /* selector miss is fine */
    }
  }
  return false;
}

export async function detectCaptcha(page: Page): Promise<boolean> {
  return anyVisible(page, CAPTCHA_HINTS);
}

export async function detectQueue(page: Page): Promise<boolean> {
  return anyVisible(page, QUEUE_HINTS);
}

export async function detectLogin(page: Page): Promise<boolean> {
  return anyVisible(page, LOGIN_HINTS);
}

export async function detectPaymentPage(page: Page): Promise<boolean> {
  return anyVisible(page, PAYMENT_HINTS);
}

export async function detectFinalOrderButton(page: Page): Promise<boolean> {
  return anyVisible(page, FINAL_ORDER_HINTS);
}

export async function detectRateLimit(page: Page): Promise<boolean> {
  return anyVisible(page, RATE_LIMIT_HINTS);
}

export async function detectOrderConfirmation(page: Page): Promise<boolean> {
  return anyVisible(page, [
    '[data-mock-confirmation]',
    'text=/order confirmed|thank you for your order|confirmation number/i',
  ]);
}

/** First obstacle found on the page, in priority order. */
export async function detectObstacle(page: Page): Promise<PageObstacle> {
  if (await detectRateLimit(page)) return 'rate_limited';
  if (await detectCaptcha(page)) return 'captcha';
  if (await detectQueue(page)) return 'queue';
  if (await detectLogin(page)) return 'login';
  if (await detectPaymentPage(page)) return 'payment';
  if (await detectFinalOrderButton(page)) return 'final_order_button';
  return 'none';
}

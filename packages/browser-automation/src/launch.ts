import { chromium, type Browser, type BrowserContext } from 'playwright';

export interface LaunchOptions {
  headless?: boolean;
  /** Record a Playwright trace into this directory (observability). */
  traceDir?: string;
}

/**
 * Launches a plain, unmodified Chromium. No stealth patches, no fingerprint
 * overrides, no proxy rotation — the browser presents itself honestly.
 */
export async function launchBrowser(opts: LaunchOptions = {}): Promise<{ browser: Browser; context: BrowserContext }> {
  const browser = await chromium.launch({ headless: opts.headless ?? true });
  const context = await browser.newContext();
  if (opts.traceDir) {
    await context.tracing.start({ screenshots: true, snapshots: true });
  }
  return { browser, context };
}

export async function closeBrowser(browser: Browser, context: BrowserContext, tracePath?: string): Promise<void> {
  if (tracePath) {
    try {
      await context.tracing.stop({ path: tracePath });
    } catch {
      /* tracing may not have been started */
    }
  }
  await context.close();
  await browser.close();
}

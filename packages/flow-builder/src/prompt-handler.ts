import type { Page } from 'playwright';

export interface PromptContext {
  page: Page;
  instruction: string;
  /** True when the flow author marked this prompt as a sensitive (purchase) action. */
  sensitive: boolean;
}

export interface PromptResult {
  ok: boolean;
  summary: string;
}

/**
 * A prompt step delegates to one of these. This is the seam where you wire
 * Claude Code (Agent SDK) with Playwright tool access: give the model the page
 * and the instruction, let it decide which clicks/fills to perform.
 *
 * The default handler below is a dependency-free heuristic so the system works
 * offline; swap in `claudePromptHandler` (see docs) for real agentic steps.
 */
export type PromptHandler = (ctx: PromptContext) => Promise<PromptResult>;

/**
 * Heuristic handler: understands a few common intents expressed in plain text
 * so prompt-steps are usable without an LLM. Recognised forms:
 *   - "click <text>"            → clicks a button/link/role with that accessible name
 *   - "fill <selector> with <value>"
 *   - "wait for <selector>"
 *   - "assert <text>"           → checks the text is visible
 * Anything else is reported as unhandled (ok:false) so the runner can pause.
 */
export const heuristicPromptHandler: PromptHandler = async ({ page, instruction }) => {
  const text = instruction.trim();

  const click = /^click (?:the )?(?:button |link )?["']?(.+?)["']?$/i.exec(text);
  if (click) {
    const name = click[1]!;
    const target = page.getByRole('button', { name, exact: false }).or(page.getByRole('link', { name, exact: false })).or(page.getByText(name, { exact: false }));
    await target.first().click({ timeout: 10_000 });
    return { ok: true, summary: `clicked "${name}"` };
  }

  const fill = /^fill (.+?) with ["']?(.+?)["']?$/i.exec(text);
  if (fill) {
    await page.locator(fill[1]!).first().fill(fill[2]!, { timeout: 10_000 });
    return { ok: true, summary: `filled ${fill[1]}` };
  }

  const wait = /^wait for (.+)$/i.exec(text);
  if (wait) {
    await page.locator(wait[1]!).first().waitFor({ timeout: 15_000 });
    return { ok: true, summary: `waited for ${wait[1]}` };
  }

  const assert = /^assert ["']?(.+?)["']?$/i.exec(text);
  if (assert) {
    const visible = await page.getByText(assert[1]!, { exact: false }).first().isVisible().catch(() => false);
    return { ok: visible, summary: visible ? `saw "${assert[1]}"` : `did not see "${assert[1]}"` };
  }

  return { ok: false, summary: `no built-in handler understood: "${text}". Wire a Claude prompt handler for free-form intents.` };
};

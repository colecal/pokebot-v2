import type { PageObstacle } from '@pokebot/browser-automation';
import type { Logger } from '@pokebot/observability';

export interface HandoffRequest {
  attemptId: string;
  traceId: string;
  retailerId: string;
  retailerName: string;
  productName: string;
  priceCents?: number;
  quantity: number;
  url: string;
  obstacle: PageObstacle | 'final_purchase' | 'checkout';
  reason: string;
}

/**
 * 'completed' = the human says they finished the step (the agent may then
 * OBSERVE the page, e.g. to confirm an order confirmation appeared);
 * 'skipped' = the human declined; the attempt is recorded and closed.
 */
export type HandoffResult = 'completed' | 'skipped';
export type HandoffHandler = (req: HandoffRequest) => Promise<HandoffResult>;

export function formatHandoffPanel(req: HandoffRequest): string {
  const price = req.priceCents !== undefined ? `$${(req.priceCents / 100).toFixed(2)}` : 'unknown';
  return [
    '┌─────────────────── HUMAN ACTION REQUIRED ───────────────────',
    `│ Item:      ${req.productName}`,
    `│ Price:     ${price}   Qty: ${req.quantity}`,
    `│ Retailer:  ${req.retailerName} (${req.retailerId})`,
    `│ URL:       ${req.url}`,
    `│ Paused at: ${req.obstacle}`,
    `│ Reason:    ${req.reason}`,
    '│',
    '│ The agent will NOT solve CAPTCHAs, advance queues, log in,',
    '│ submit payment, or place this order. Complete the step in the',
    '│ browser window, then tell the agent to continue observing.',
    '└──────────────────────────────────────────────────────────────',
  ].join('\n');
}

/** Non-interactive default: prints the panel and records the pause. */
export function consoleHandoffHandler(logger: Logger): HandoffHandler {
  return async (req) => {
    // eslint-disable-next-line no-console
    console.log(formatHandoffPanel(req));
    logger.info('human handoff requested', {
      trace_id: req.traceId,
      attempt_id: req.attemptId,
      obstacle: req.obstacle,
      retailer: req.retailerId,
      url: req.url,
    });
    return 'skipped';
  };
}

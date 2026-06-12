import { z } from 'zod';

/**
 * A Flow is an ordered list of automation Steps authored interactively and
 * replayed by the runner. Steps are the only way automation is described in
 * this system — there is no YAML watchlist or per-retailer adapter.
 */

const Locator = z.object({
  /** CSS/Playwright selector. */
  selector: z.string().optional(),
  /** Accessible text to match (role/text based), an alternative to selector. */
  text: z.string().optional(),
});

export const StepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('goto'), url: z.string().url() }),
  z.object({ type: z.literal('click'), ...Locator.shape }),
  z.object({ type: z.literal('fill'), selector: z.string(), value: z.string(), secret: z.boolean().default(false) }),
  z.object({ type: z.literal('waitFor'), selector: z.string().optional(), ms: z.number().int().positive().optional() }),
  z.object({ type: z.literal('assertText'), text: z.string() }),
  z.object({ type: z.literal('screenshot'), label: z.string().default('step') }),
  // Loops the advance action until the queue element disappears.
  z.object({
    type: z.literal('advanceQueue'),
    advanceSelector: z.string(),
    queueSelector: z.string(),
    maxAdvances: z.number().int().positive().default(20),
    pollMs: z.number().int().positive().default(1000),
  }),
  z.object({
    type: z.literal('enterPayment'),
    cardSelector: z.string(),
    expirySelector: z.string(),
    cvcSelector: z.string(),
    submitSelector: z.string().optional(),
  }),
  z.object({
    type: z.literal('placeOrder'),
    selector: z.string(),
    confirmationSelector: z.string().optional(),
  }),
  // Delegates to a pluggable handler (e.g. Claude + Playwright) to act on the
  // current page from a natural-language instruction.
  z.object({
    type: z.literal('prompt'),
    instruction: z.string(),
    sensitive: z.boolean().default(false),
  }),
]);

export type Step = z.infer<typeof StepSchema>;
export type StepType = Step['type'];

export const FlowSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1),
  /** The site this flow automates. Used by the authorizer for sensitive steps. */
  target: z.object({
    base_url: z.string().url(),
    /** Set true to assert you own/control this target (enables autonomous payment + order placement). */
    i_own_this: z.boolean().default(false),
  }),
  /** Reusable secret values referenced by fill steps via $name (kept out of the flow file). */
  payment_fixture: z
    .object({ card: z.string(), expiry: z.string(), cvc: z.string() })
    .optional(),
  steps: z.array(StepSchema).default([]),
});

export type Flow = z.infer<typeof FlowSchema>;

/** Step types that perform an autonomous purchase action and require an authorized target. */
export const SENSITIVE_STEP_TYPES: ReadonlySet<StepType> = new Set(['advanceQueue', 'enterPayment', 'placeOrder']);

export function isSensitive(step: Step): boolean {
  if (step.type === 'prompt') return step.sensitive;
  return SENSITIVE_STEP_TYPES.has(step.type);
}

export function describeStep(step: Step, index: number): string {
  const n = `${index + 1}.`;
  switch (step.type) {
    case 'goto':
      return `${n} goto ${step.url}`;
    case 'click':
      return `${n} click ${step.selector ?? `text="${step.text}"`}`;
    case 'fill':
      return `${n} fill ${step.selector} = ${step.secret ? '••••' : JSON.stringify(step.value)}`;
    case 'waitFor':
      return `${n} waitFor ${step.selector ?? `${step.ms}ms`}`;
    case 'assertText':
      return `${n} assertText "${step.text}"`;
    case 'screenshot':
      return `${n} screenshot ${step.label}`;
    case 'advanceQueue':
      return `${n} advanceQueue (click ${step.advanceSelector} until ${step.queueSelector} gone) [sensitive]`;
    case 'enterPayment':
      return `${n} enterPayment ${step.cardSelector} [sensitive]`;
    case 'placeOrder':
      return `${n} placeOrder ${step.selector} [sensitive]`;
    case 'prompt':
      return `${n} prompt "${step.instruction}"${step.sensitive ? ' [sensitive]' : ''}`;
  }
}

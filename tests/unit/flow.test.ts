import { describe, expect, it } from 'vitest';
import { FlowSchema, StepSchema, authorizeTarget, describeStep, isSensitive } from '@pokebot/flow-builder';

describe('flow schema', () => {
  it('parses a minimal flow with defaults', () => {
    const flow = FlowSchema.parse({ name: 'f1', target: { base_url: 'http://127.0.0.1:4310' }, steps: [] });
    expect(flow.version).toBe(1);
    expect(flow.target.i_own_this).toBe(false);
  });

  it('validates each step shape via the discriminated union', () => {
    expect(() => StepSchema.parse({ type: 'goto', url: 'not-a-url' })).toThrow();
    expect(StepSchema.parse({ type: 'goto', url: 'http://x.test' }).type).toBe('goto');
    expect(StepSchema.parse({ type: 'fill', selector: '#q', value: '1' })).toMatchObject({ secret: false });
    expect(() => StepSchema.parse({ type: 'nope' })).toThrow();
  });

  it('classifies sensitive purchase steps', () => {
    expect(isSensitive({ type: 'goto', url: 'http://x.test' })).toBe(false);
    expect(isSensitive({ type: 'click', selector: '#a' })).toBe(false);
    expect(isSensitive({ type: 'advanceQueue', advanceSelector: '#a', queueSelector: '#q', maxAdvances: 5, pollMs: 100 })).toBe(true);
    expect(isSensitive({ type: 'enterPayment', cardSelector: '#c', expirySelector: '#e', cvcSelector: '#v' })).toBe(true);
    expect(isSensitive({ type: 'placeOrder', selector: '#p' })).toBe(true);
    expect(isSensitive({ type: 'prompt', instruction: 'click buy', sensitive: true })).toBe(true);
    expect(isSensitive({ type: 'prompt', instruction: 'read price', sensitive: false })).toBe(false);
  });

  it('describes steps for the REPL/log', () => {
    expect(describeStep({ type: 'goto', url: 'http://x.test' }, 0)).toContain('goto');
    expect(describeStep({ type: 'placeOrder', selector: '#p' }, 4)).toContain('[sensitive]');
    expect(describeStep({ type: 'fill', selector: '#c', value: '4242', secret: true }, 1)).toContain('••••');
  });
});

describe('target authorization', () => {
  const flow = (over: Record<string, unknown>) => FlowSchema.parse({ name: 'f', target: { base_url: 'http://x.test', ...over }, steps: [] });

  it('authorizes localhost/sandbox targets unconditionally', () => {
    const f = FlowSchema.parse({ name: 'f', target: { base_url: 'http://127.0.0.1:4310' }, steps: [] });
    expect(authorizeTarget(f, {}).authorized).toBe(true);
  });

  it('does not authorize an external target by default', () => {
    expect(authorizeTarget(flow({}), {}).authorized).toBe(false);
  });

  it('authorizes an owner-declared external target with a proof token', () => {
    const owned = FlowSchema.parse({ name: 'f', target: { base_url: 'https://shop.mine.test', i_own_this: true }, steps: [] });
    expect(authorizeTarget(owned, {}).authorized).toBe(false);
    expect(authorizeTarget(owned, { POKEBOT_FLOW_TOKEN: 'secret' }).authorized).toBe(true);
  });

  it('honors a pinned token hash', () => {
    const owned = FlowSchema.parse({ name: 'f', target: { base_url: 'https://shop.mine.test', i_own_this: true }, steps: [] });
    const env = { POKEBOT_FLOW_TOKEN: 'test', POKEBOT_FLOW_TOKEN_SHA256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' };
    expect(authorizeTarget(owned, env).authorized).toBe(true);
    expect(authorizeTarget(owned, { ...env, POKEBOT_FLOW_TOKEN: 'wrong' }).authorized).toBe(false);
  });

  it('authorizes a host on the allowlist with a token', () => {
    const ext = FlowSchema.parse({ name: 'f', target: { base_url: 'https://shop.partner.test' }, steps: [] });
    expect(authorizeTarget(ext, { POKEBOT_FLOW_TOKEN: 't', POKEBOT_AUTHORIZED_HOSTS: 'shop.partner.test' }).authorized).toBe(true);
  });
});

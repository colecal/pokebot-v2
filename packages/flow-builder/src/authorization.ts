import { createHash } from 'node:crypto';
import type { Flow } from './flow.js';

/**
 * The single safeguard this system keeps: autonomous purchase actions
 * (advance-queue / payment / place-order) only run against targets you are
 * authorized to automate. Everything non-sensitive runs anywhere.
 *
 * A target is authorized when ANY of:
 *  - the host is localhost / 127.0.0.1 (sandboxes, your dev server), or
 *  - the flow declares `i_own_this: true` AND the env proof token is present
 *    (optionally pinned to POKEBOT_FLOW_TOKEN_SHA256), or
 *  - the host is on POKEBOT_AUTHORIZED_HOSTS (comma-separated) with the token.
 */
export interface AuthDecision {
  authorized: boolean;
  reason: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);

export function authorizeTarget(flow: Flow, env: NodeJS.ProcessEnv = process.env): AuthDecision {
  const host = new URL(flow.target.base_url).hostname;

  if (LOCAL_HOSTS.has(host)) {
    return { authorized: true, reason: `local target (${host}) — sandbox/dev, full autonomy` };
  }

  const token = env.POKEBOT_FLOW_TOKEN;
  const tokenOk = (() => {
    if (!token) return false;
    const pinned = env.POKEBOT_FLOW_TOKEN_SHA256;
    if (!pinned) return true;
    return createHash('sha256').update(token).digest('hex') === pinned.toLowerCase();
  })();

  const allowedHosts = (env.POKEBOT_AUTHORIZED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  if (flow.target.i_own_this && tokenOk) {
    return { authorized: true, reason: `owner-declared target with verified proof token` };
  }
  if (allowedHosts.includes(host) && tokenOk) {
    return { authorized: true, reason: `host ${host} is on POKEBOT_AUTHORIZED_HOSTS with verified token` };
  }

  return {
    authorized: false,
    reason: `host "${host}" is not authorized for autonomous purchase steps. Set i_own_this + POKEBOT_FLOW_TOKEN for a site you control, or run against localhost.`,
  };
}

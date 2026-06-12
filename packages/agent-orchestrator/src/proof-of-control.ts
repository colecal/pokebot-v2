import { createHash } from 'node:crypto';
import type { ProofOfControl } from '@pokebot/policy-engine';
import type { WatchlistFile } from '@pokebot/watchlists';

/**
 * Verifies operator control of first-party domains before owned-store
 * autonomy is granted. The config names an environment variable; the operator
 * must set it (optionally pinned to a SHA-256 in a signed config) on the
 * machine running the agent. Without a verified proof, POL-020 blocks every
 * owned-store action.
 */
export function verifyProofOfControl(
  ownedStore: NonNullable<WatchlistFile['owned_store']> | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ProofOfControl {
  if (!ownedStore) return { verified: false, allowlistedDomains: [] };

  const { method, env_var, expected_token_sha256 } = ownedStore.proof_of_control;
  const token = env[env_var];
  if (!token) return { verified: false, method, allowlistedDomains: [] };

  if (expected_token_sha256) {
    const actual = createHash('sha256').update(token).digest('hex');
    if (actual !== expected_token_sha256.toLowerCase()) {
      return { verified: false, method, allowlistedDomains: [] };
    }
  }

  return { verified: true, method, allowlistedDomains: ownedStore.domains };
}

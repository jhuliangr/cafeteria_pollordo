/**
 * Environment → typed Config.
 *
 *   PORT                LB listen port                      (default 8000)
 *   INSTANCES           comma-separated backend base URLs   (default http://localhost:8081,http://localhost:8082)
 *   STRATEGY            sticky | round-robin | random       (default sticky)
 *   REDIRECT_MODE       smart | strict-302                  (default smart)
 *   HEALTH_PATH         path probed on each instance
 *                       (default /api/v1/payments?storeId=lb-health-probe —
 *                        the Payments service has no dedicated health endpoint
 *                        and we cannot add one, so we probe a real read-only
 *                        API call: it returns 200 [] and exercises the full
 *                        MVC stack, which is a stronger signal than a static
 *                        page anyway)
 *   HEALTH_INTERVAL_MS  time between health sweeps          (default 3000)
 *   HEALTH_TIMEOUT_MS   per-probe timeout                   (default 2000)
 *   UNHEALTHY_AFTER     consecutive failures -> unhealthy   (default 2)
 *   HEALTHY_AFTER       consecutive successes -> healthy    (default 2)
 */

import type { Config, RedirectMode, Strategy } from './types.ts';
import { REDIRECT_MODES, STRATEGIES } from './types.ts';

const DEFAULT_INSTANCES = 'http://localhost:8081,http://localhost:8082';
const DEFAULT_HEALTH_PATH = '/api/v1/payments?storeId=lb-health-probe';

function oneOf<T extends string>(name: string, raw: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`Unknown ${name} "${raw}" — use ${allowed.join(' | ')}`);
  }
  return raw as T;
}

function positiveInt(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

/** Throws with a human-readable message on any invalid value. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: positiveInt('PORT', env.PORT ?? '8000'),
    strategy: oneOf<Strategy>('STRATEGY', env.STRATEGY ?? 'sticky', STRATEGIES),
    redirectMode: oneOf<RedirectMode>('REDIRECT_MODE', env.REDIRECT_MODE ?? 'smart', REDIRECT_MODES),
    healthPath: env.HEALTH_PATH ?? DEFAULT_HEALTH_PATH,
    healthIntervalMs: positiveInt('HEALTH_INTERVAL_MS', env.HEALTH_INTERVAL_MS ?? '3000'),
    healthTimeoutMs: positiveInt('HEALTH_TIMEOUT_MS', env.HEALTH_TIMEOUT_MS ?? '2000'),
    unhealthyAfter: positiveInt('UNHEALTHY_AFTER', env.UNHEALTHY_AFTER ?? '2'),
    healthyAfter: positiveInt('HEALTHY_AFTER', env.HEALTHY_AFTER ?? '2'),
    initialInstances: (env.INSTANCES ?? DEFAULT_INSTANCES)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/**
 * Admin API (under /lb/, never redirected):
 *   GET    /lb/instances          state of every registered instance
 *   POST   /lb/instances          {"url": "http://host:port"}  register at runtime
 *   DELETE /lb/instances?url=...  deregister at runtime
 *   GET    /lb/health             the balancer's own liveness + healthy count
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HealthChecker } from '../health.ts';
import type { InstanceRegistry } from '../registry.ts';
import type { Config, Instance } from '../types.ts';
import { readBody, sendJson } from './respond.ts';

export type AdminHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;

/** Public projection of an instance — keeps internal counters out of the API. */
function instanceView(i: Instance) {
  return {
    url: i.url,
    healthy: i.healthy,
    consecutiveFailures: i.consecutiveFailures,
    consecutiveSuccesses: i.consecutiveSuccesses,
    totalRedirects: i.totalRedirects,
    lastProbe: i.lastProbe,
  };
}

export function createAdminHandler(
  registry: InstanceRegistry,
  healthChecker: HealthChecker,
  config: Config,
): AdminHandler {
  return async (req, res, url) => {
    if (url.pathname === '/lb/health' && req.method === 'GET') {
      const healthy = registry.healthy().length;
      return sendJson(req, res, healthy > 0 ? 200 : 503, {
        status: healthy > 0 ? 'UP' : 'NO_HEALTHY_INSTANCES',
        strategy: config.strategy,
        redirectMode: config.redirectMode,
        healthyInstances: healthy,
        totalInstances: registry.size,
      });
    }

    if (url.pathname === '/lb/instances') {
      if (req.method === 'GET') {
        return sendJson(req, res, 200, registry.all().map(instanceView));
      }
      if (req.method === 'POST') {
        let target: string;
        try {
          const parsed: unknown = JSON.parse(await readBody(req));
          target = new URL((parsed as { url: string }).url).href;
        } catch {
          return sendJson(req, res, 400, { error: 'body must be {"url": "http://host:port"}' });
        }
        const instance = registry.add(target);
        // Probe the newcomer right away instead of waiting a full interval.
        void healthChecker.sweep();
        return sendJson(req, res, 201, instanceView(instance));
      }
      if (req.method === 'DELETE') {
        const target = url.searchParams.get('url');
        if (!target) return sendJson(req, res, 400, { error: 'pass ?url=http://host:port' });
        const removed = registry.remove(target);
        return sendJson(req, res, removed ? 200 : 404, { removed });
      }
    }

    return sendJson(req, res, 404, { error: `unknown admin route ${req.method} ${url.pathname}` });
  };
}

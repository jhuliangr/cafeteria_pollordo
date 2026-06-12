/** The actual load-balancing response: pick an instance, answer a redirect. */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { InstanceRegistry } from '../registry.ts';
import type { Picker } from '../strategies.ts';
import type { Config, RedirectMode } from '../types.ts';
import { corsHeaders } from './respond.ts';

export type RedirectHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => void;

/**
 * 302 vs 307 — the assignment asks for 302, and that is what we answer for
 * GET/HEAD. But RFC 9110 lets clients rewrite POST into GET when following a
 * 302 (browsers and curl -L both do), which would silently drop the payment
 * body. 307 Temporary Redirect is the variant with identical semantics that
 * forbids the method change, so in "smart" mode body-carrying methods get 307.
 * Set REDIRECT_MODE=strict-302 to answer 302 unconditionally.
 */
export function redirectStatusFor(method: string | undefined, mode: RedirectMode): number {
  if (mode === 'strict-302') return 302;
  return method === 'GET' || method === 'HEAD' ? 302 : 307;
}

export function createRedirectHandler(registry: InstanceRegistry, picker: Picker, config: Config): RedirectHandler {
  return (req, res, url) => {
    const healthy = registry.healthy();
    if (healthy.length === 0) {
      res.writeHead(503, { 'Retry-After': '3', ...corsHeaders(req) });
      res.end('No healthy backend instances available.\n');
      return;
    }

    const instance = picker(req, healthy);
    instance.totalRedirects += 1;
    const status = redirectStatusFor(req.method, config.redirectMode);
    const location = instance.url + url.pathname + url.search;
    console.log(`[redirect] ${req.method} ${url.pathname}${url.search} -> ${status} ${location}`);
    res.writeHead(status, {
      Location: location,
      // Never let a client (or a shared cache) memorise the chosen instance:
      // the next request must come back to the balancer for a fresh decision.
      'Cache-Control': 'no-store',
      ...corsHeaders(req),
    });
    res.end();
  };
}

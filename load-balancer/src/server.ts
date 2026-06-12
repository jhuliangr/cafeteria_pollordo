/**
 * Redirect load balancer for the StarHarbour Payments service (harbour-cloud-26).
 *
 * Instead of proxying traffic, it answers every request with an HTTP redirect
 * (RFC 9110 §15.4.3) pointing at one of the healthy backend instances. The
 * client then talks to that instance directly — the balancer never carries the
 * payload, so it stays cheap and is never a bandwidth bottleneck.
 *
 * Zero dependencies, no build step — run with: node src/server.ts
 * (Node ≥ 22.18 executes TypeScript directly via type stripping.)
 *
 * This file is only the composition root: it loads config, wires the modules
 * together and owns the HTTP listener. All behaviour lives in the modules —
 * see config.ts (env reference), registry.ts, health.ts, strategies.ts and
 * http/{admin,redirect,respond}.ts.
 */

import http from 'node:http';
import { loadConfig } from './config.ts';
import { HealthChecker } from './health.ts';
import { createAdminHandler } from './http/admin.ts';
import { createRedirectHandler } from './http/redirect.ts';
import { corsHeaders, sendJson } from './http/respond.ts';
import { InstanceRegistry } from './registry.ts';
import { createPicker } from './strategies.ts';

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const registry = new InstanceRegistry(config.initialInstances);
const healthChecker = new HealthChecker(registry, config);
const handleAdmin = createAdminHandler(registry, healthChecker, config);
const handleRedirect = createRedirectHandler(registry, createPicker(config.strategy), config);

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  // CORS preflight: the browser asks us before sending POSTs with custom headers.
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { ...corsHeaders(req), 'Access-Control-Max-Age': '600' });
    return res.end();
  }

  if (url.pathname === '/lb' || url.pathname.startsWith('/lb/')) {
    handleAdmin(req, res, url).catch((err) => {
      console.error('[admin] error:', err);
      if (!res.headersSent) sendJson(req, res, 500, { error: 'internal error' });
    });
    return;
  }

  handleRedirect(req, res, url);
});

server.listen(config.port, () => {
  console.log(`Redirect load balancer listening on http://localhost:${config.port}`);
  console.log(
    `  strategy=${config.strategy} redirectMode=${config.redirectMode} healthPath=${config.healthPath}`,
  );
  const urls = registry.all().map((i) => i.url);
  console.log(`  instances: ${urls.join(', ') || '(none — register via POST /lb/instances)'}`);
  healthChecker.start();
});

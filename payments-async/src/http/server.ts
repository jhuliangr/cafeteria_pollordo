/**
 * HTTP API:
 *   POST /requests              {"payments":[ ... ]}  -> 202 {requestId, accepted, rejected}
 *   GET  /requests/:id          -> 200 status view  (?details=1 to include payment rows)
 *   GET  /healthz               -> 200/503 cluster liveness + topology
 */

import http from 'node:http';
import type { Config } from '../config.ts';
import type { Pools } from '../db/pools.ts';
import type { PaymentsService } from '../service.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS });
  res.end(payload);
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') return resolve(undefined);
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function pingAll(pools: Pools): Promise<{ coordinator: boolean; shards: boolean[] }> {
  const ping = async (q: () => Promise<unknown>) => {
    try {
      await q();
      return true;
    } catch {
      return false;
    }
  };
  const coordinator = await ping(() => pools.coordinator.query('SELECT 1'));
  const shards = await Promise.all(pools.shards.map((p) => ping(() => p.query('SELECT 1'))));
  return { coordinator, shards };
}

export function createServer(service: PaymentsService, pools: Pools, config: Config): http.Server {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = req.method ?? 'GET';

    if (method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }

    void route(req, res, url, method, service, pools, config).catch((err) => {
      console.error('[http] error:', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    });
  });
}

async function route(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  method: string,
  service: PaymentsService,
  pools: Pools,
  config: Config,
): Promise<void> {
  // POST /requests accept a bulk request, return its id immediately.
  if (url.pathname === '/requests' && method === 'POST') {
    let body: unknown;
    try {
      body = await readJson(req);
    } catch (err) {
      return sendJson(res, 400, { error: (err as Error).message });
    }
    const payments = (body as { payments?: unknown })?.payments;
    if (!Array.isArray(payments) || payments.length === 0) {
      return sendJson(res, 400, { error: 'body must be {"payments": [ ... ]} with at least one payment' });
    }
    const result = await service.submitBulk(payments);
    return sendJson(res, 202, result);
  }

  // GET /requests/:id query status by the id returned above.
  const match = /^\/requests\/([^/]+)$/.exec(url.pathname);
  if (match && method === 'GET') {
    const withPayments = url.searchParams.get('details') === '1';
    const status = await service.getStatus(decodeURIComponent(match[1]), withPayments);
    if (!status) return sendJson(res, 404, { error: 'unknown request id' });
    return sendJson(res, 200, status);
  }

  if (url.pathname === '/healthz' && method === 'GET') {
    const health = await pingAll(pools);
    const allUp = health.coordinator && health.shards.every(Boolean);
    return sendJson(res, allUp ? 200 : 503, {
      status: allUp ? 'UP' : 'DEGRADED',
      shardCount: pools.shardCount,
      remotePaymentsUrl: config.remotePaymentsUrl,
      coordinator: health.coordinator ? 'UP' : 'DOWN',
      shards: health.shards.map((up, i) => ({ index: i, status: up ? 'UP' : 'DOWN' })),
    });
  }

  sendJson(res, 404, { error: `not found: ${method} ${url.pathname}` });
}

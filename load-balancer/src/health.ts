/**
 * Active health checking with flap damping.
 *
 * Passive checks (observing real traffic) are impossible in a redirect LB —
 * after the redirect the client talks to the instance directly and we never
 * see the outcome — so periodic active probing is the only option.
 *
 * Flap damping: an instance is marked DOWN only after `unhealthyAfter`
 * consecutive failures and UP again only after `healthyAfter` consecutive
 * successes, so one lost packet doesn't eject an instance and a single lucky
 * response doesn't readmit a dying one.
 */

import type { InstanceRegistry } from './registry.ts';
import type { Config, Instance, ProbeResult } from './types.ts';

export class HealthChecker {
  readonly #registry: InstanceRegistry;
  readonly #config: Config;

  constructor(registry: InstanceRegistry, config: Config) {
    this.#registry = registry;
    this.#config = config;
  }

  /** Probes immediately (so instances become eligible fast), then periodically. */
  start(): void {
    void this.sweep();
    setInterval(() => void this.sweep(), this.#config.healthIntervalMs).unref();
  }

  /** One probe pass over every registered instance, in parallel. */
  async sweep(): Promise<void> {
    await Promise.all(this.#registry.all().map((instance) => this.#check(instance)));
  }

  async #check(instance: Instance): Promise<void> {
    const result = await this.#probe(instance);
    instance.lastProbe = result;
    if (result.ok) {
      instance.consecutiveSuccesses += 1;
      instance.consecutiveFailures = 0;
      if (!instance.healthy && instance.consecutiveSuccesses >= this.#config.healthyAfter) {
        instance.healthy = true;
        console.log(`[health] ${instance.url} is UP (${result.latencyMs}ms)`);
      }
    } else {
      instance.consecutiveFailures += 1;
      instance.consecutiveSuccesses = 0;
      if (instance.healthy && instance.consecutiveFailures >= this.#config.unhealthyAfter) {
        instance.healthy = false;
        console.log(`[health] ${instance.url} is DOWN (${result.error ?? `HTTP ${result.status}`})`);
      }
    }
  }

  async #probe(instance: Instance): Promise<ProbeResult> {
    const started = Date.now();
    try {
      const res = await fetch(instance.url + this.#config.healthPath, {
        signal: AbortSignal.timeout(this.#config.healthTimeoutMs),
      });
      // Drain the body so the socket can be reused.
      await res.arrayBuffer().catch(() => {});
      return {
        at: new Date().toISOString(),
        ok: res.ok, // any 2xx counts as alive
        status: res.status,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const error =
        err instanceof Error && err.name === 'TimeoutError'
          ? `timeout after ${this.#config.healthTimeoutMs}ms`
          : err instanceof Error
            ? err.message
            : String(err);
      return { at: new Date().toISOString(), ok: false, status: null, latencyMs: Date.now() - started, error };
    }
  }
}

/**
 * The instance pool: the single owner of which backends exist and what state
 * they are in. Everything else (health checker, strategies, admin API) reads
 * or mutates instances exclusively through this registry.
 *
 * Instance lifecycle: registered -> probed -> healthy/unhealthy.
 * A new instance starts NOT eligible (healthy=false) until the health checker
 * promotes it, so we never redirect a client to a backend we have never seen
 * alive.
 */

import type { Instance } from './types.ts';

/** Strips path/trailing slash so the same backend can't register twice. */
function normalizeUrl(raw: string): string {
  return new URL(raw).origin;
}

export class InstanceRegistry {
  readonly #instances = new Map<string, Instance>();

  constructor(initialUrls: string[] = []) {
    initialUrls.forEach((url) => this.add(url));
  }

  /** Idempotent: re-adding an existing URL returns the existing state. */
  add(rawUrl: string): Instance {
    const url = normalizeUrl(rawUrl);
    const existing = this.#instances.get(url);
    if (existing) return existing;
    const instance: Instance = {
      url,
      healthy: false,
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      lastProbe: null,
      totalRedirects: 0,
    };
    this.#instances.set(url, instance);
    return instance;
  }

  remove(rawUrl: string): boolean {
    return this.#instances.delete(normalizeUrl(rawUrl));
  }

  all(): Instance[] {
    return [...this.#instances.values()];
  }

  healthy(): Instance[] {
    return this.all().filter((i) => i.healthy);
  }

  get size(): number {
    return this.#instances.size;
  }
}

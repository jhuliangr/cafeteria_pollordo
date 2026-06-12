export const STRATEGIES = ['sticky', 'round-robin', 'random'] as const;
export type Strategy = (typeof STRATEGIES)[number];

export const REDIRECT_MODES = ['smart', 'strict-302'] as const;
export type RedirectMode = (typeof REDIRECT_MODES)[number];

export interface ProbeResult {
  at: string;
  ok: boolean;
  status: number | null;
  latencyMs: number;
  error?: string;
}

export interface Instance {
  url: string;
  healthy: boolean;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  lastProbe: ProbeResult | null;
  totalRedirects: number;
}

export interface Config {
  port: number;
  strategy: Strategy;
  redirectMode: RedirectMode;
  healthPath: string;
  healthIntervalMs: number;
  healthTimeoutMs: number;
  unhealthyAfter: number;
  healthyAfter: number;
  initialInstances: string[];
}

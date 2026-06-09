import { useMemo, useState } from 'react';
import { mapWithConcurrency, sendPayment, type ClientOptions } from '../lib/client.ts';
import type { ValidPayment, RowError } from '../lib/validate.ts';
import type { Options, LineState } from '../types.ts';

export function usePaymentRun(valid: ValidPayment[], opts: Options) {
  const [running, setRunning] = useState(false);
  const [lineStates, setLineStates] = useState<Record<number, LineState>>({});
  const [finished, setFinished] = useState(false);

  const outcomes = useMemo(
    () =>
      Object.values(lineStates)
        .filter((s): s is Extract<LineState, { kind: 'done' }> => s.kind === 'done')
        .map((s) => s.outcome),
    [lineStates],
  );

  function reset() {
    setLineStates({});
    setFinished(false);
  }

  async function run() {
    reset();
    setRunning(true);

    if (opts.dryRun) {
      const states: Record<number, LineState> = {};
      for (const p of valid) {
        states[p.line] = {
          kind: 'done',
          outcome: { line: p.line, status: 'replayed', paymentId: '(dry-run)', attempts: 0 },
        };
      }
      setLineStates(states);
      setFinished(true);
      setRunning(false);
      return;
    }

    const clientOpts: ClientOptions = {
      baseUrl: opts.url.trim(),
      maxRetries: opts.maxRetries,
      baseDelayMs: 200,
      maxDelayMs: 5_000,
      requestTimeoutMs: opts.timeout,
      runScope: 'manual-entry',
    };

    await mapWithConcurrency(valid, opts.concurrency, async (p) => {
      const outcome = await sendPayment(p, clientOpts, (line, ev) => {
        setLineStates((prev) => ({
          ...prev,
          [line]: {
            kind: 'sending',
            detail:
              ev.phase === 'retry-wait'
                ? `retry ${ev.attempt} in ${ev.detail}`
                : `attempt ${ev.attempt}`,
          },
        }));
      });
      setLineStates((prev) => ({ ...prev, [p.line]: { kind: 'done', outcome } }));
      return outcome;
    });

    setFinished(true);
    setRunning(false);
  }

  function downloadReport(invalid: RowError[]) {
    const report = {
      generatedAt: new Date().toISOString(),
      dryRun: opts.dryRun,
      url: opts.url.trim() || '(proxied /api)',
      summary: {
        sent: outcomes.length,
        created: outcomes.filter((o) => o.status === 'created').length,
        replayed: outcomes.filter((o) => o.status === 'replayed').length,
        failed: outcomes.filter((o) => o.status === 'failed').length,
        invalid: invalid.length,
      },
      results: outcomes,
      invalid,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'run-report.json';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return { running, finished, lineStates, run, reset, outcomes, downloadReport };
}

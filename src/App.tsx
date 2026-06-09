import { useMemo, useRef, useState } from 'react';
import { validateRow } from './lib/validate.ts';
import { DEFAULT_OPTIONS, type Options, type RowData, type RowInput } from './types.ts';
import { usePaymentRun } from './hooks/usePaymentRun.ts';
import { RowForm } from './components/RowForm.tsx';
import { OptionsPanel } from './components/OptionsPanel.tsx';
import { RowsTable } from './components/RowsTable.tsx';
import { SummaryPanel } from './components/SummaryPanel.tsx';
import { SAMPLE_ROWS } from './sample.ts';

export default function App() {
  const [rows, setRows] = useState<RowData[]>([]);
  const [opts, setOpts] = useState<Options>(DEFAULT_OPTIONS);
  const nextId = useRef(1);

  const { valid, invalid } = useMemo(() => {
    const valid = [];
    const invalid = [];
    for (const row of rows) {
      const result = validateRow({
        line: row.id,
        values: {
          storeId: row.storeId,
          coffeeType: row.coffeeType,
          price: row.price,
          currency: row.currency,
          loyaltyCardId: row.loyaltyCardId,
        },
      });
      if (result.ok) valid.push(result.payment);
      else invalid.push(result.error);
    }
    return { valid, invalid };
  }, [rows]);

  const { running, finished, lineStates, run, reset, outcomes, downloadReport } = usePaymentRun(
    valid,
    opts,
  );

  const invalidMap = useMemo(
    () => new Map(invalid.map((e) => [e.line, e.errors])),
    [invalid],
  );

  function addRow(data: RowInput) {
    setRows((prev) => [...prev, { ...data, id: nextId.current++ }]);
    reset();
  }

  function removeRow(id: number) {
    setRows((prev) => prev.filter((r) => r.id !== id));
    reset();
  }

  function loadSample() {
    setRows((prev) => [...prev, ...SAMPLE_ROWS.map((d) => ({ ...d, id: nextId.current++ }))]);
    reset();
  }

  function clearRows() {
    setRows([]);
    reset();
  }

  return (
    <div className="page">
      <header>
        <h1>Cafeteria Pollordo</h1>
        <p className="sub">
          Build your payment list row by row and reliably propagate every payment to the Payments
          API — idempotency keys, retry with backoff, bounded concurrency.
        </p>
      </header>

      <section className="card">
        <h2>1 · Add payments</h2>
        <RowForm
          onAdd={addRow}
          onLoadSample={loadSample}
          onClear={rows.length > 0 ? clearRows : undefined}
        />
      </section>

      {rows.length > 0 && (
        <>
          <section className="card">
            <h2>2 · Options</h2>
            <OptionsPanel opts={opts} onChange={setOpts} />
            <div className="actions">
              <button
                className="btn primary"
                disabled={valid.length === 0 || running}
                onClick={run}
              >
                {running
                  ? 'Working…'
                  : opts.dryRun
                    ? `Validate ${valid.length} row(s)`
                    : `Send ${valid.length} payment(s)`}
              </button>
              {finished && (
                <button className="btn ghost" onClick={() => downloadReport(invalid)}>
                  Download report
                </button>
              )}
              <span className="counts">
                {valid.length} valid · {invalid.length} invalid
              </span>
            </div>
          </section>

          {finished && <SummaryPanel outcomes={outcomes} invalidCount={invalid.length} />}

          <section className="card">
            <h2>3 · Rows</h2>
            <RowsTable
              rows={rows}
              invalidMap={invalidMap}
              lineStates={lineStates}
              onRemove={removeRow}
            />
          </section>
        </>
      )}

      <footer>
        Posts to <code>{(opts.url.trim() || '') + '/api/v1/payments'}</code> with{' '}
        <code>Store-Id</code> and a deterministic <code>Idempotency-Key</code>. Re-running the same
        batch replays originals instead of duplicating.
      </footer>
    </div>
  );
}

import type { RowData, LineState } from '../types.ts';
import type { SendOutcome } from '../lib/client.ts';

type Props = {
  rows: RowData[];
  invalidMap: Map<number, string[]>;
  lineStates: Record<number, LineState>;
  onRemove: (id: number) => void;
};

export function RowsTable({ rows, invalidMap, lineStates, onRemove }: Props) {
  return (
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Store</th>
          <th>Coffee</th>
          <th>Price</th>
          <th>Cur.</th>
          <th>Loyalty</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          const errs = invalidMap.get(row.id);
          const st = lineStates[row.id];
          return (
            <tr key={row.id} className={errs ? 'invalid' : ''}>
              <td>{i + 1}</td>
              <td>{row.storeId}</td>
              <td>{row.coffeeType}</td>
              <td>{row.price}</td>
              <td>{row.currency}</td>
              <td>{row.loyaltyCardId}</td>
              <td>
                {errs ? (
                  <span className="status invalid" title={errs.join('; ')}>
                    ✗ {errs.join('; ')}
                  </span>
                ) : st?.kind === 'done' ? (
                  <StatusBadge outcome={st.outcome} />
                ) : st?.kind === 'sending' ? (
                  <span className="status sending">⏳ {st.detail}</span>
                ) : (
                  <span className="status pending">— ready</span>
                )}
              </td>
              <td>
                <button
                  className="btn ghost small"
                  onClick={() => onRemove(row.id)}
                  title="Remove row"
                >
                  ×
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function StatusBadge({ outcome }: { outcome: SendOutcome }) {
  if (outcome.status === 'failed') {
    return (
      <span className="status failed" title={outcome.reason}>
        ✗ failed · {outcome.reason}
      </span>
    );
  }
  const label = outcome.status === 'created' ? '✓ created' : '↺ replayed';
  return (
    <span className={`status ${outcome.status}`}>
      {label}
      {outcome.paymentId !== '(dry-run)' && <span className="pid"> · {outcome.paymentId}</span>}
      {outcome.attempts > 1 && <span className="att"> · {outcome.attempts} attempts</span>}
    </span>
  );
}

import { useMemo } from 'react';
import type { SendOutcome } from '../lib/client.ts';

type Props = {
  outcomes: SendOutcome[];
  invalidCount: number;
};

export function SummaryPanel({ outcomes, invalidCount }: Props) {
  const { created, replayed, failed } = useMemo(
    () => ({
      created: outcomes.filter((o) => o.status === 'created').length,
      replayed: outcomes.filter((o) => o.status === 'replayed').length,
      failed: outcomes.filter((o) => o.status === 'failed').length,
    }),
    [outcomes],
  );

  return (
    <section className="card summary">
      <h2>Summary</h2>
      <div className="chips">
        <span className="chip created">created {created}</span>
        <span className="chip replayed">replayed {replayed}</span>
        <span className="chip failed">failed {failed}</span>
        <span className="chip invalid">invalid {invalidCount}</span>
      </div>
    </section>
  );
}

import type { Options } from '../types.ts';

type Props = {
  opts: Options;
  onChange: (opts: Options) => void;
};

export function OptionsPanel({ opts, onChange }: Props) {
  function set<K extends keyof Options>(key: K, value: Options[K]) {
    onChange({ ...opts, [key]: value });
  }

  return (
    <div className="opts">
      <label>
        Central System URL
        <input
          type="text"
          placeholder="(empty = proxied /api → localhost:8080)"
          value={opts.url}
          onChange={(e) => set('url', e.target.value)}
        />
        <small>Leave empty to use the Vite proxy (avoids CORS).</small>
      </label>
      <label>
        Concurrency
        <input
          type="number"
          min={1}
          value={opts.concurrency}
          onChange={(e) => set('concurrency', Number(e.target.value))}
        />
      </label>
      <label>
        Max retries
        <input
          type="number"
          min={0}
          value={opts.maxRetries}
          onChange={(e) => set('maxRetries', Number(e.target.value))}
        />
      </label>
      <label>
        Timeout (ms)
        <input
          type="number"
          min={100}
          step={100}
          value={opts.timeout}
          onChange={(e) => set('timeout', Number(e.target.value))}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={opts.dryRun}
          onChange={(e) => set('dryRun', e.target.checked)}
        />
        Dry run (validate only, no network)
      </label>
    </div>
  );
}

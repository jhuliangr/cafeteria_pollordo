import { useState } from 'react';
import { COFFEE_TYPES } from '../lib/validate.ts';
import type { RowInput } from '../types.ts';

const EMPTY: RowInput = {
  storeId: '',
  coffeeType: '',
  price: '',
  currency: '',
  loyaltyCardId: '',
};

type Props = {
  onAdd: (data: RowInput) => void;
  onLoadSample: () => void;
  onClear?: () => void;
};

export function RowForm({ onAdd, onLoadSample, onClear }: Props) {
  const [form, setForm] = useState<RowInput>(EMPTY);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    onAdd(form);
    setForm(EMPTY);
  }

  function set(field: keyof RowInput, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="row-form-grid">
        <label>
          <div className='flex'>

            Store ID
            <div>
              <button className='btn small' type="button" onClick={() => set('storeId', crypto.randomUUID())}>Generate uuid</button>
            </div>
          </div>
          <input
            value={form.storeId}
            onChange={(e) => set('storeId', e.target.value)}
            placeholder="store-london-01"
            required
          />
        </label>
        <label>
          Coffee type
          <select value={form.coffeeType} onChange={(e) => set('coffeeType', e.target.value)} required>
            <option value="">— select —</option>
            {COFFEE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Price
          <input
            type="text"
            value={form.price}
            onChange={(e) => set('price', e.target.value)}
            placeholder="3.50"
            required
          />
        </label>
        <label>
          Currency
          <input
            value={form.currency}
            onChange={(e) => set('currency', e.target.value.toUpperCase())}
            placeholder="EUR"
            maxLength={3}
            required
          />
        </label>
        <label>
          Loyalty card ID
          <input
            value={form.loyaltyCardId}
            onChange={(e) => set('loyaltyCardId', e.target.value)}
            placeholder="card-001"
            required
          />
        </label>
      </div>
      <div className="row" style={{ justifyContent: 'flex-start' }}>
        <button type="submit" className="btn primary">
          Add row
        </button>
        <button type="button" className="btn ghost" onClick={onLoadSample}>
          Load sample
        </button>
        {onClear && (
          <button type="button" className="btn ghost" onClick={onClear}>
            Clear all
          </button>
        )}
      </div>
    </form>
  );
}

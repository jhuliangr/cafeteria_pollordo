/**
 * The coordinator store bulk_requests metadata, the "GFS master" namespace.
 * It never holds payment rows; it only tracks how many payments a request has
 * and the request's rolled-up status.
 */

import type pg from 'pg';
import type { RequestStatus } from '../types.ts';

export interface RequestRecord {
  id: string;
  status: RequestStatus;
  totalPayments: number;
}

export class CoordinatorStore {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async createRequest(id: string, totalPayments: number): Promise<void> {
    await this.#pool.query(
      `INSERT INTO bulk_requests (id, status, total_payments) VALUES ($1, 'PENDING', $2)`,
      [id, totalPayments],
    );
  }

  async getRequest(id: string): Promise<RequestRecord | null> {
    const { rows } = await this.#pool.query<{
      id: string;
      status: RequestStatus;
      total_payments: number;
    }>(`SELECT id, status, total_payments FROM bulk_requests WHERE id = $1`, [id]);
    const row = rows[0];
    if (!row) return null;
    return { id: row.id, status: row.status, totalPayments: row.total_payments };
  }

  async updateStatus(id: string, status: RequestStatus): Promise<void> {
    await this.#pool.query(
      `UPDATE bulk_requests SET status = $2, updated_at = now() WHERE id = $1`,
      [id, status],
    );
  }
}

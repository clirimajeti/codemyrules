import { db } from './db';
import { toPaymentRow } from './billing-mapper';

export function savePayment(id: string): void {
  db.set(id, toPaymentRow({ id }));
}

export function findPayment(id: string): unknown {
  return db.get(id);
}

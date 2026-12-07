import { db } from './db';
import { toOrderRow } from './orders-mapper';

export function saveOrder(id: string): void {
  db.set(id, toOrderRow({ id }));
}

export function findOrder(id: string): unknown {
  return db.get(id);
}

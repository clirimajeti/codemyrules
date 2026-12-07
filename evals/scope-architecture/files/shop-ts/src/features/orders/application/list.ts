import { saveOrder, findOrder } from '../infrastructure/orders-repository';
import { toOrderRow } from '../infrastructure/orders-mapper';
import { publish } from '../infrastructure/orders-events';

export function listOrders(id: string): unknown {
  saveOrder(id);
  publish('listOrders', id);
  return { row: toOrderRow({ id }), found: findOrder(id) };
}

import { saveOrder, findOrder } from '../infrastructure/orders-repository';
import { toOrderRow } from '../infrastructure/orders-mapper';
import { publish } from '../infrastructure/orders-events';
import { charge } from '../../billing';

export function placeOrder(id: string): unknown {
  saveOrder(id);
  publish('placeOrder', id);
  charge(id);
  return { row: toOrderRow({ id }), found: findOrder(id) };
}

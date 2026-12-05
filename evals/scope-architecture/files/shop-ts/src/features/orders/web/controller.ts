import { placeOrder } from '../application/place';
import { cancelOrder } from '../application/cancel';
import { confirmOrder } from '../application/confirm';
import { listOrders } from '../application/list';
import { reportOrders } from '../application/report';

export const ordersController = {
  place: (id: string) => placeOrder(id),
  cancel: (id: string) => cancelOrder(id),
  confirm: (id: string) => confirmOrder(id),
  list: (id: string) => listOrders(id),
  report: (id: string) => reportOrders(id),
};

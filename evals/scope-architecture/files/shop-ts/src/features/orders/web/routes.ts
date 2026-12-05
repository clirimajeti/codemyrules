import { ordersController } from './controller';
import { listOrders } from '../application/list';

export const ordersRoutes = {
  'GET /orders': () => listOrders('all'),
  'POST /orders': (id: string) => ordersController.place(id),
};

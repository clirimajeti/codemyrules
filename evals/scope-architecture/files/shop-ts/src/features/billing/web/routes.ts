import { billingController } from './controller';
import { listPayments } from '../application/list';

export const billingRoutes = {
  'GET /billing': () => listPayments('all'),
  'POST /billing': (id: string) => billingController.charge(id),
};

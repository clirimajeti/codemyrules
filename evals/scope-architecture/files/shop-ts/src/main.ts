import { ordersRoutes } from './features/orders';
import { billingRoutes } from './features/billing';

export const routes = { ...ordersRoutes, ...billingRoutes };

import { findOrder } from '../infrastructure/orders-repository';

export const lookup = (id: string) => findOrder(id);

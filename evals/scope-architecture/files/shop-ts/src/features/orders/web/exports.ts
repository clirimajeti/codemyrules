import { placeOrder } from '../application/place';
import { cancelOrder } from '../application/cancel';
import { confirmOrder } from '../application/confirm';
import { listOrders } from '../application/list';
import { reportOrders } from '../application/report';

export const all = [placeOrder, cancelOrder, confirmOrder, listOrders, reportOrders];

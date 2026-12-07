import { listOrders } from '../application/list';
import { reportOrders } from '../application/report';

export function present(id: string): string {
  return JSON.stringify({ list: listOrders(id), report: reportOrders(id) });
}

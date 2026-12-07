import { listPayments } from '../application/list';
import { reportPayments } from '../application/report';

export function present(id: string): string {
  return JSON.stringify({ list: listPayments(id), report: reportPayments(id) });
}

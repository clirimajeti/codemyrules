import { savePayment, findPayment } from '../infrastructure/billing-repository';
import { toPaymentRow } from '../infrastructure/billing-mapper';
import { publish } from '../infrastructure/billing-events';

export function listPayments(id: string): unknown {
  savePayment(id);
  publish('listPayments', id);
  return { row: toPaymentRow({ id }), found: findPayment(id) };
}

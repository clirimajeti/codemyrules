import { savePayment, findPayment } from '../infrastructure/billing-repository';
import { toPaymentRow } from '../infrastructure/billing-mapper';
import { publish } from '../infrastructure/billing-events';

export function chargePayment(id: string): unknown {
  savePayment(id);
  publish('chargePayment', id);
  return { row: toPaymentRow({ id }), found: findPayment(id) };
}

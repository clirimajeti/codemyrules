import { chargePayment } from '../application/charge';
import { refundPayment } from '../application/refund';

export function validate(id: string): boolean {
  return id.length > 0 && chargePayment !== refundPayment;
}

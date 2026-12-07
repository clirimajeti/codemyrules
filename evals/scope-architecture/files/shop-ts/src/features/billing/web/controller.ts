import { chargePayment } from '../application/charge';
import { refundPayment } from '../application/refund';
import { invoicePayment } from '../application/invoice';
import { listPayments } from '../application/list';
import { reportPayments } from '../application/report';

export const billingController = {
  charge: (id: string) => chargePayment(id),
  refund: (id: string) => refundPayment(id),
  invoice: (id: string) => invoicePayment(id),
  list: (id: string) => listPayments(id),
  report: (id: string) => reportPayments(id),
};

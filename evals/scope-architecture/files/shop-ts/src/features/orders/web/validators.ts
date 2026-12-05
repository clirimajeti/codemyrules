import { placeOrder } from '../application/place';
import { cancelOrder } from '../application/cancel';

export function validate(id: string): boolean {
  return id.length > 0 && placeOrder !== cancelOrder;
}

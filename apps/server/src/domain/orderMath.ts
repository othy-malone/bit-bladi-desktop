/** Pure order-total math (§39) — kept separate from orderService's I/O so it can be unit-tested directly. */
export function calculateSubtotal(items: { price: number; quantity: number }[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

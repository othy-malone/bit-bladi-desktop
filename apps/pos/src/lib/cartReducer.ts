import { MAX_ORDER_ITEM_QUANTITY } from "@bit-bladi/types";
import type { MenuItemDto } from "@bit-bladi/types";

export interface CartLine {
  menuItemId: string;
  name: string;
  price: string;
  quantity: number;
  notes?: string;
}

export type CartAction =
  | { type: "add"; item: MenuItemDto }
  | { type: "increment"; menuItemId: string }
  | { type: "decrement"; menuItemId: string }
  | { type: "remove"; menuItemId: string }
  | { type: "setNotes"; menuItemId: string; notes: string }
  | { type: "clear" };

/**
 * The cart is client-side only until "Send Order" is pressed (§7) — there
 * is no server round-trip per add/remove/qty-change, keeping order entry
 * fast (§44). A line never goes above MAX_ORDER_ITEM_QUANTITY — the same
 * limit the order API enforces.
 */
export function cartReducer(state: CartLine[], action: CartAction): CartLine[] {
  switch (action.type) {
    case "add": {
      const existing = state.find((line) => line.menuItemId === action.item.id);
      if (existing) {
        return state.map((line) =>
          line.menuItemId === action.item.id
            ? { ...line, quantity: Math.min(MAX_ORDER_ITEM_QUANTITY, line.quantity + 1) }
            : line
        );
      }
      return [
        ...state,
        { menuItemId: action.item.id, name: action.item.name, price: action.item.price, quantity: 1 },
      ];
    }
    case "increment":
      return state.map((line) =>
        line.menuItemId === action.menuItemId
          ? { ...line, quantity: Math.min(MAX_ORDER_ITEM_QUANTITY, line.quantity + 1) }
          : line
      );
    case "decrement":
      return state
        .map((line) =>
          line.menuItemId === action.menuItemId ? { ...line, quantity: line.quantity - 1 } : line
        )
        .filter((line) => line.quantity > 0);
    case "remove":
      return state.filter((line) => line.menuItemId !== action.menuItemId);
    case "setNotes":
      return state.map((line) =>
        line.menuItemId === action.menuItemId ? { ...line, notes: action.notes } : line
      );
    case "clear":
      return [];
    default:
      return state;
  }
}

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSocket } from "./useSocket";

// Anything that can change a sale, a payment or a cancellation.
const SALES_EVENTS = [
  "payment.completed",
  "payment.voided",
  "payment.confirmed",
  "refund.updated",
  "order.created",
  "cancellation.approved",
  "cancellation.rejected",
];

/**
 * Refreshes the given queries the moment a sale, payment, refund or
 * cancellation happens; each query's own polling covers a dropped socket (§11).
 */
export function useRefreshOnSalesEvents(queryKeys: string[][]) {
  const socket = useSocket();
  const queryClient = useQueryClient();
  const keys = JSON.stringify(queryKeys);
  useEffect(() => {
    if (!socket) return;
    const refresh = () => {
      for (const queryKey of JSON.parse(keys) as string[][]) queryClient.invalidateQueries({ queryKey });
    };
    for (const event of SALES_EVENTS) socket.on(event, refresh);
    return () => {
      for (const event of SALES_EVENTS) socket.off(event, refresh);
    };
  }, [socket, queryClient, keys]);
}

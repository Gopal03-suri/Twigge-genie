import type { OrderStatus } from "@/db/schema";
import { getOrderService, type OrderService, type OrderView } from "./order";

export const DEFAULT_ORDER_POLL_MS = 5_000;
export const DEFAULT_ORDER_STREAM_MAX_MS = 50_000;
const SSE_RETRY_MS = 2_000;

const TERMINAL_ORDER_STATUSES = new Set<OrderStatus>([
  "DELIVERED",
  "CANCELLED",
]);

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return TERMINAL_ORDER_STATUSES.has(status);
}

function formatSseEvent(event: string, data: unknown, id?: string): string {
  const lines: string[] = [];
  if (id) lines.push(`id: ${id}`);
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join("\n")}\n\n`;
}

export interface OrderStreamOptions {
  userId: string;
  orderId: string;
  orderService?: Pick<OrderService, "trackOrder">;
  abortSignal?: AbortSignal;
  pollIntervalMs?: number;
  maxDurationMs?: number;
}

/**
 * Streams status updates for a single order owned by `userId` over SSE.
 * Verifies ownership before opening the stream so unauthorized/missing orders
 * return normal HTTP errors. Closes gracefully before serverless host timeouts
 * with an `event: timeout` hint so clients reconnect and re-read status.
 */
export async function createOrderStatusStreamResponse(
  options: OrderStreamOptions
): Promise<Response> {
  const orderService = options.orderService ?? getOrderService();
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_ORDER_POLL_MS;
  const maxDurationMs = options.maxDurationMs ?? DEFAULT_ORDER_STREAM_MAX_MS;

  // Enforce ownership, auth scope, and valid UUID before starting SSE headers.
  const initialOrder = await orderService.trackOrder(
    options.userId,
    options.orderId
  );

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const startedAt = Date.now();
      let lastStatus: OrderStatus = initialOrder.status;
      let lastCancellable = initialOrder.cancellable;

      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const finish = () => {
        if (closed) return;
        closed = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        options.abortSignal?.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      };

      const onAbort = () => {
        finish();
      };

      options.abortSignal?.addEventListener("abort", onAbort, { once: true });

      const emitStatus = (order: OrderView) => {
        send(
          formatSseEvent(
            "status",
            order,
            `${order.id}:${order.status}:${Date.now()}`
          )
        );
      };

      send(`retry: ${SSE_RETRY_MS}\n\n`);
      emitStatus(initialOrder);

      if (isTerminalOrderStatus(initialOrder.status) || options.abortSignal?.aborted) {
        finish();
        return;
      }

      const scheduleNext = () => {
        if (closed) return;
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= maxDurationMs) {
          send(formatSseEvent("timeout", { reconnect: true, orderId: initialOrder.id }));
          finish();
          return;
        }

        const waitMs = Math.min(pollIntervalMs, Math.max(0, maxDurationMs - elapsedMs));
        timer = setTimeout(async () => {
          timer = null;
          if (closed || options.abortSignal?.aborted) {
            finish();
            return;
          }

          try {
            const latest = await orderService.trackOrder(
              options.userId,
              options.orderId
            );
            if (
              latest.status !== lastStatus ||
              latest.cancellable !== lastCancellable
            ) {
              lastStatus = latest.status;
              lastCancellable = latest.cancellable;
              emitStatus(latest);
            } else {
              send(": ping\n\n");
            }

            if (isTerminalOrderStatus(latest.status)) {
              finish();
              return;
            }
          } catch {
            // Stop cleanly if the order was removed or became inaccessible.
            send(
              formatSseEvent("error", {
                message: "Could not read order status. Please reconnect.",
              })
            );
            finish();
            return;
          }

          scheduleNext();
        }, waitMs);
      };

      scheduleNext();
    },
    cancel() {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

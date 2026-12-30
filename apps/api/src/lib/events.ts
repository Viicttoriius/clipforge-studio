import type { ServerEvent } from "@clipforge/shared";
import type { WebSocket } from "@fastify/websocket";

/**
 * Bus de eventos en memoria hacia clientes WebSocket conectados (UI de escritorio).
 */
export class EventBus {
  private readonly sockets = new Set<WebSocket>();

  attach(socket: WebSocket): () => void {
    this.sockets.add(socket);
    const detach = () => {
      this.sockets.delete(socket);
    };
    socket.on("close", detach);
    socket.on("error", detach);
    return detach;
  }

  broadcast(event: ServerEvent): void {
    if (this.sockets.size === 0) return;
    const payload = JSON.stringify(event);
    for (const ws of this.sockets) {
      if (ws.readyState === ws.OPEN) {
        ws.send(payload);
      }
    }
  }

  get clientCount(): number {
    return this.sockets.size;
  }
}

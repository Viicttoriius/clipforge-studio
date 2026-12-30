import { useEffect, useRef, useState } from "react";
import type { ServerEvent } from "@clipforge/shared";
import { getWsUrl } from "./api.js";

export type WsConnectionState = "connecting" | "live" | "reconnecting";

export function useLiveEvents(onEvent: (event: ServerEvent) => void): {
  wsState: WsConnectionState;
  lastEventText: string | null;
} {
  const [wsState, setWsState] = useState<WsConnectionState>("connecting");
  const [lastEventText, setLastEventText] = useState<string | null>(null);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let disposed = false;
    let retryMs = 1_000;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(getWsUrl());

      ws.onopen = () => {
        if (disposed) return;
        retryMs = 1_000;
        setWsState("live");
      };

      ws.onmessage = (msg) => {
        try {
          const ev = JSON.parse(String(msg.data)) as ServerEvent;
          handlerRef.current(ev);
          switch (ev.type) {
            case "hello":
              setLastEventText(`API v${ev.serverVersion} conectada`);
              break;
            case "vod.upserted":
              setLastEventText(`VOD actualizado: ${ev.vod.title}`);
              break;
            case "job.updated":
              setLastEventText(`Job ${ev.job.type}: ${Math.round(ev.job.progress * 100)}% (${ev.job.status})`);
              break;
            case "ai.call":
              setLastEventText(
                `IA ${ev.provider} · ${ev.task} (${ev.ok ? "OK" : "FALLO"} · ${ev.latencyMs}ms)`,
              );
              break;
            case "health.updated":
              setLastEventText(`System Health: ${ev.report.overall.toUpperCase()}`);
              break;
          }
        } catch {
          // ignorar tramas no JSON
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsState("reconnecting");
        timer = setTimeout(connect, retryMs);
        retryMs = Math.min(8_000, retryMs * 1.6);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, []);

  return { wsState, lastEventText };
}

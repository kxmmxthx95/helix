import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

// Shared by the room games (A-Math, UNO): one WebSocket to a Durable Object room, state pushed on every change.

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");

export function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => { const t = window.setInterval(() => set((n) => n + 1), ms); return () => window.clearInterval(t); }, [ms]);
}

type ServerMsg<V> = { t: "state"; view: V } | { t: "error"; msg: string } | { t: "fatal"; msg: string };

/** `proto` is the game's route name on the worker (`/amath`, `/uno`). The view carries the server's `now` so timers ignore clock skew. */
export function useGameRoom<V extends { now: number }, C>(proto: string, code: string, create: boolean, onFatal: (msg: string) => void, onError: (msg: string) => void) {
  const [view, setView] = useState<V | null>(null);
  const [offline, setOffline] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const skew = useRef(0);
  const cb = useRef({ onFatal, onError });
  cb.current = { onFatal, onError };

  useEffect(() => {
    let dead = false, retry: number | undefined, creating = create;
    const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "").replace(/^http/, "ws");
    async function open() {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      if (dead) return;
      if (!base || !token) { dead = true; return cb.current.onFatal("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้"); }
      // the token travels as a WebSocket subprotocol: browsers cannot set Authorization here and a URL would end up in logs
      const s = new WebSocket(`${base}/${proto}?code=${code}${creating ? "&create=1" : ""}`, [proto, token]);
      ws.current = s;
      s.onopen = () => { creating = false; setOffline(false); };
      s.onmessage = (e) => {
        const m = JSON.parse(e.data) as ServerMsg<V>;
        if (m.t === "state") { skew.current = m.view.now - Date.now(); setView(m.view); }
        else if (m.t === "error") cb.current.onError(m.msg);
        else { dead = true; cb.current.onFatal(m.msg); }
      };
      s.onclose = () => { if (!dead) { setOffline(true); retry = window.setTimeout(open, 1500); } };
    }
    void open();
    return () => { dead = true; window.clearTimeout(retry); ws.current?.close(); };
  }, [proto, code, create]);

  const send = (m: C) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m)); };
  return { view, offline, send, serverNow: () => Date.now() + skew.current };
}

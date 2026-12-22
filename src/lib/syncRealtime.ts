const DEFAULT_SUPABASE_URL = "https://quxxbbkbgbnehxtlrkfz.supabase.co";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_LX5ev-X9K1V0eFzUtsjthA_Bv6QEuaz";

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Deterministic fallback hash if WebCrypto subtle is unavailable
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

function buildRealtimeWsUrl(baseUrl: string, apiKey: string): string | null {
  try {
    const clean = (baseUrl.trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
    const u = new URL(clean);
    const proto = u.protocol === "http:" ? "ws:" : "wss:";
    return `${proto}//${u.host}/realtime/v1/websocket?apikey=${encodeURIComponent(
      apiKey.trim() || DEFAULT_SUPABASE_PUBLISHABLE_KEY
    )}&vsn=1.0.0`;
  } catch {
    return null;
  }
}

export class SyncRealtimeClient {
  private readonly deviceId =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;

  private ws: WebSocket | null = null;
  private topic: string | null = null;
  private configKey: string | null = null;
  private wsUrl: string | null = null;
  private joined = false;
  private pendingNotify = false;
  private manuallyClosed = true;
  private hasConnectedOnce = false;
  private msgRef = 1;
  private heartbeatTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private onRemoteHint: (() => void) | null = null;
  private onReconnect: (() => void) | null = null;
  private onStatusChange: ((connected: boolean) => void) | null = null;

  public async connect(params: {
    syncCode: string;
    supabaseUrl?: string;
    supabaseKey?: string;
    onRemoteHint: () => void;
    onReconnect: () => void;
    onStatusChange?: (connected: boolean) => void;
  }): Promise<void> {
    const code = params.syncCode.trim();
    if (code.length < 12) {
      this.disconnect();
      return;
    }

    const baseUrl = (params.supabaseUrl || "").trim() || DEFAULT_SUPABASE_URL;
    const apiKey = (params.supabaseKey || "").trim() || DEFAULT_SUPABASE_PUBLISHABLE_KEY;
    const nextConfigKey = `${baseUrl}|${apiKey}|${code}`;

    this.onRemoteHint = params.onRemoteHint;
    this.onReconnect = params.onReconnect;
    this.onStatusChange = params.onStatusChange ?? null;

    if (
      this.configKey === nextConfigKey &&
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.disconnect();
    this.configKey = nextConfigKey;
    this.manuallyClosed = false;
    this.hasConnectedOnce = false;
    this.reconnectAttempt = 0;

    const hash = await sha256Hex(code);
    if (this.manuallyClosed || this.configKey !== nextConfigKey) return;

    this.topic = `realtime:freeflix-sync-${hash.slice(0, 32)}`;
    this.wsUrl = buildRealtimeWsUrl(baseUrl, apiKey);
    if (!this.wsUrl) return;

    this.openSocket();
  }

  public disconnect(): void {
    this.manuallyClosed = true;
    this.configKey = null;
    this.topic = null;
    this.joined = false;
    this.pendingNotify = false;
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.onStatusChange?.(false);
  }

  public notifyPeers(): void {
    if (this.manuallyClosed || !this.topic) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.joined) {
      this.sendBroadcast();
    } else {
      this.pendingNotify = true;
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private nextRef(): string {
    return String(this.msgRef++);
  }

  private sendJson(obj: unknown): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(obj));
    } catch {
      // ignore
    }
  }

  private sendBroadcast(): void {
    if (!this.topic) return;
    this.sendJson({
      topic: this.topic,
      event: "broadcast",
      payload: {
        type: "broadcast",
        event: "sync-hint",
        payload: { sender: this.deviceId, ts: Date.now() },
      },
      ref: this.nextRef(),
    });
  }

  private openSocket(): void {
    if (this.manuallyClosed || !this.wsUrl || !this.topic) return;
    this.clearTimers();
    this.joined = false;

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    let joinRef = "";

    ws.addEventListener("open", () => {
      if (this.ws !== ws || this.manuallyClosed || !this.topic) return;
      joinRef = this.nextRef();
      this.sendJson({
        topic: this.topic,
        event: "phx_join",
        payload: { config: { broadcast: { self: false, ack: false } } },
        ref: joinRef,
      });

      this.heartbeatTimer = window.setInterval(() => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          this.sendJson({
            topic: "phoenix",
            event: "heartbeat",
            payload: {},
            ref: this.nextRef(),
          });
        }
      }, 25_000);
    });

    ws.addEventListener("message", (ev) => {
      if (this.ws !== ws || this.manuallyClosed) return;
      let msg: {
        event?: string;
        ref?: string;
        payload?: {
          status?: string;
          event?: string;
          payload?: { sender?: string };
        };
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.event === "phx_reply" && msg.ref === joinRef && msg.payload?.status === "ok") {
        this.joined = true;
        this.reconnectAttempt = 0;
        this.onStatusChange?.(true);
        if (this.hasConnectedOnce) {
          this.onReconnect?.();
        }
        this.hasConnectedOnce = true;
        if (this.pendingNotify) {
          this.pendingNotify = false;
          this.sendBroadcast();
        }
        return;
      }

      if (msg.event === "broadcast" && msg.payload?.event === "sync-hint") {
        const sender = msg.payload?.payload?.sender;
        if (sender && sender === this.deviceId) return;
        this.onRemoteHint?.();
      }
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.joined = false;
      this.clearTimers();
      this.onStatusChange?.(false);
      if (!this.manuallyClosed) {
        this.scheduleReconnect();
      }
    });

    ws.addEventListener("error", () => {
      // close event handles reconnect
    });
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer !== null) return;
    const delays = [1000, 2000, 5000, 10000, 20000];
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }
}

export const syncRealtime = new SyncRealtimeClient();

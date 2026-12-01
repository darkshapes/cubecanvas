// Browser client for the local cubecanvas server.
//
// The SSE parser and the reconnection orchestrator are pure logic with an
// injectable transport, so they are tested headless. The default transport
// uses the global `fetch` (available in browsers and node >= 18).
//
// The client is a mirror: it forwards local operations to the server and
// applies every state snapshot it receives. The server is the source of truth.

import {
  parseState,
  encodeOp,
  type ClientOp,
  type StateMessage,
} from "./protocol.ts";

// --- SSE parsing (incremental, cross-chunk safe) ---

export interface SseParser {
  // Feed raw bytes; returns any complete, valid StateMessages decoded so far.
  feed(chunk: Uint8Array): StateMessage[];
}

export function createSseParser(): SseParser {
  let buffer = "";
  const decoder = new TextDecoder();
  return {
    feed(chunk: Uint8Array): StateMessage[] {
      buffer += decoder.decode(chunk, { stream: true });
      const out: StateMessage[] = [];
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const msg = parseBlock(block);
        if (msg !== null) out.push(msg);
      }
      return out;
    },
  };
}

// Parse one SSE block (the text between blank lines) into a StateMessage,
// or null if it has no data / is malformed.
function parseBlock(block: string): StateMessage | null {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
    .join("\n");
  if (!data) return null;
  try {
    return parseState(JSON.parse(data));
  } catch {
    return null;
  }
}

// --- transport ---

// The seam between the client logic and the network. Tests inject a fake;
// the default uses fetch.
export interface ClientTransport {
  sendOp(base: string, op: ClientOp): Promise<void>;
  // Open the state stream. Call `onOpen` once the connection is established,
  // then push raw chunks as they arrive. Resolve when the stream ends
  // normally; reject on error or abort.
  openStream(
    base: string,
    signal: AbortSignal,
    push: (chunk: Uint8Array) => void,
    onOpen: () => void,
  ): Promise<void>;
}

function defaultTransport(): ClientTransport {
  return {
    async sendOp(base: string, op: ClientOp): Promise<void> {
      await fetch(base + "/op", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: encodeOp(op),
      });
    },
    async openStream(base: string, signal: AbortSignal, push, onOpen): Promise<void> {
      const res = await fetch(base + "/stream", { signal });
      if (!res.ok || res.body === null) {
        throw new Error("stream unavailable: " + res.status);
      }
      onOpen();
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value !== undefined) push(value);
      }
    },
  };
}

// --- client orchestrator ---

export interface StateClient {
  readonly connected: boolean;
  connect: () => void;
  disconnect: () => void;
  send: (op: ClientOp) => void;
  onState: (fn: (msg: StateMessage) => void) => () => void;
  onStatus: (fn: (connected: boolean) => void) => () => void;
}

export interface CreateClientOptions {
  base: string;
  transport?: ClientTransport;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export function createStateClient(opts: CreateClientOptions): StateClient {
  const transport = opts.transport ?? defaultTransport();
  const base = opts.base;
  const baseDelay = opts.baseDelayMs ?? 500;
  const maxDelay = opts.maxDelayMs ?? 8000;

  const stateListeners = new Set<(m: StateMessage) => void>();
  const statusListeners = new Set<(c: boolean) => void>();
  let parser: SseParser | null = null;
  let connected = false;
  let stopped = true; // true when not actively trying to stay connected
  let abort: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let retries = 0;

  function setConnected(c: boolean): void {
    if (connected === c) return;
    connected = c;
    for (const fn of statusListeners) fn(c);
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer !== null) return;
    const delay = Math.min(maxDelay, baseDelay * 2 ** retries);
    retries++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void runStream();
    }, delay);
  }

  async function runStream(): Promise<void> {
    if (stopped) return;
    const controller = new AbortController();
    abort = controller;
    parser = createSseParser(); // fresh parser per connection
    try {
      await transport.openStream(
        base,
        controller.signal,
        (chunk) => {
          for (const msg of parser!.feed(chunk)) {
            for (const fn of stateListeners) fn(msg);
          }
        },
        () => {
          setConnected(true);
          retries = 0; // a healthy connection resets the backoff
        },
      );
    } catch {
      // network error or abort; handled in finally
    } finally {
      if (abort === controller) {
        abort = null;
        setConnected(false);
        if (!stopped) scheduleReconnect();
      }
    }
  }

  return {
    get connected(): boolean {
      return connected;
    },
    connect(): void {
      stopped = false;
      retries = 0;
      if (abort === null && reconnectTimer === null) void runStream();
    },
    disconnect(): void {
      stopped = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      abort?.abort();
      abort = null;
      setConnected(false);
    },
    send(op: ClientOp): void {
      void transport.sendOp(base, op).catch(() => {
        // Server offline; the reconnect will resync from the server's truth.
      });
    },
    onState(fn: (m: StateMessage) => void): () => void {
      stateListeners.add(fn);
      return () => {
        stateListeners.delete(fn);
      };
    },
    onStatus(fn: (c: boolean) => void): () => void {
      statusListeners.add(fn);
      return () => {
        statusListeners.delete(fn);
      };
    },
  };
}

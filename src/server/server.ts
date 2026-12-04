// Local, server-authoritative state for the placed cubes.
//
// The pure state machine (createServerState / applyServerOp / ...) and the
// request router (createRouter) have no open sockets and are tested headless
// with mock request/response objects. createServer() binds node:http;
// runServer() is the CLI entry point (node src/server/server.ts).
//
// Protocol (see src/protocol.ts):
//   POST /op     body = a ClientOp            -> 200 { "ok": true }
//   GET  /stream  text/event-stream           -> `data: <StateMessage>\n\n`
//   GET  /state  application/json             -> the current StateMessage
//   GET  /api    application/json             -> { name, state } (also /)
//   OPTIONS *   preflight                     -> 204 + CORS headers
//
// The page is served from a different origin (the vite dev server), so every
// response carries permissive CORS headers. Local-only, so `*` is fine.

import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLattice } from "../interface/lattice.ts";
import {
  parseOp,
  encodeState,
  cellsFromLattice,
  type LatticeLike,
  type ClientOp,
  type StateMessage,
} from "../protocol.ts";

export interface ServerState {
  N: number;
  occupied: Uint8Array;
  revision: number;
  listeners: ((msg: StateMessage) => void)[];
}

// Build a fresh server state of size N, starting hollow.
export function createServerState(N: number): ServerState {
  const lat = createLattice(Math.max(1, N | 0));
  return { N: lat.N, occupied: lat.occupied, revision: 0, listeners: [] };
}

// Serialize the current state as a wire snapshot.
export function stateMessage(state: ServerState): StateMessage {
  const latticeLike: LatticeLike = {
    N: state.N,
    occupied: state.occupied,
    encode: (x, y, z) => (z * state.N + y) * state.N + x,
    decode: (i) => {
      const n = state.N;
      return { gz: (i / (n * n)) | 0, gy: ((i / n) | 0) % n, gx: i % n };
    },
    inBounds: (x, y, z) => x >= 0 && x < state.N && y >= 0 && y < state.N && z >= 0 && z < state.N,
  };
  return { type: "state", revision: state.revision, n: state.N, cells: cellsFromLattice(latticeLike) };
}

// Subscribe to state changes (after every applied op). Returns an unsubscribe.
export function subscribe(state: ServerState, listener: (msg: StateMessage) => void): () => void {
  state.listeners.push(listener);
  return () => {
    const i = state.listeners.indexOf(listener);
    if (i >= 0) state.listeners.splice(i, 1);
  };
}

function broadcast(state: ServerState): void {
  const msg = stateMessage(state);
  for (const listener of state.listeners) listener(msg);
}

// Rebuild the occupancy buffer for a new lattice size, dropping all cells.
function rebuild(state: ServerState, N: number): void {
  const lat = createLattice(Math.max(1, N | 0));
  state.N = lat.N;
  state.occupied = lat.occupied;
}

// Apply a client operation. Out-of-bounds cells and malformed ops are
// ignored (no revision bump, no broadcast). Returns the new revision.
export function applyServerOp(state: ServerState, op: ClientOp | null): number {
  if (op === null) return state.revision;
  switch (op.op) {
    case "sync":
      break;
    case "reset":
      state.occupied.fill(0);
      break;
    case "place":
    case "erase": {
      const [x, y, z] = op.cell;
      if (x < 0 || y < 0 || z < 0 || x >= state.N || y >= state.N || z >= state.N) return state.revision;
      const i = (z * state.N + y) * state.N + x;
      state.occupied[i] = op.op === "place" ? 1 : 0;
      break;
    }
    case "setN":
      rebuild(state, op.n);
      break;
  }
  state.revision++;
  broadcast(state);
  return state.revision;
}

// --- Persistence (plain JSON file, debounced) ---

export function serializeState(state: ServerState): string {
  return JSON.stringify({
    n: state.N,
    revision: state.revision,
    cells: stateMessage(state).cells.map((c) => c.join(",")),
  });
}

export function loadStateFromJSON(json: string): { N: number; revision: number; occupied: Uint8Array } {
  const raw = JSON.parse(json) as { n?: unknown; revision?: unknown; cells?: unknown };
  const n = Math.max(1, (raw.n as number) | 0);
  const revision = Math.max(0, (raw.revision as number) | 0);
  const occupied = new Uint8Array(n * n * n);
  if (Array.isArray(raw.cells)) {
    for (const c of raw.cells) {
      const parts = String(c).split(",").map(Number);
      const x = parts[0];
      const y = parts[1];
      const z = parts[2];
      if (
        typeof x === "number" && typeof y === "number" && typeof z === "number" &&
        Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z) &&
        x >= 0 && y >= 0 && z >= 0 && x < n && y < n && z < n
      ) {
        occupied[(z * n + y) * n + x] = 1;
      }
    }
  }
  return { N: n, revision, occupied };
}

// Read the state file if present; null on missing file or parse error.
export function readStateFile(path: string): { N: number; revision: number; occupied: Uint8Array } | null {
  try {
    if (!existsSync(path)) return null;
    return loadStateFromJSON(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// --- HTTP routing (pure; no sockets) ---

// Minimal structural shapes so the router is testable with mock req/res.
export interface ReqLike {
  method?: string;
  url?: string;
  on(event: string, cb: (...args: unknown[]) => void): void;
}
export interface ResLike {
  writeHead(status: number, headers?: Record<string, string | number>): void;
  write(data: string): void;
  end(data?: string): void;
}

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "content-type",
};

// Build a request handler bound to `state`. `deps.clients` tracks live SSE
// responses; `deps.scheduleSave` debounces a file write. Returns (req, res) => void.
export function createRouter(state: ServerState, deps: { clients: Set<ResLike>; scheduleSave: () => void }) {
  const { clients, scheduleSave } = deps;
  const sendState = (res: ResLike): void => {
    res.write("data: " + encodeState(stateMessage(state)) + "\n\n");
  };

  // Broadcast to every live SSE client.
  subscribe(state, (msg) => {
    const line = "data: " + encodeState(msg) + "\n\n";
    for (const res of clients) res.write(line);
  });

  return function handle(req: ReqLike, res: ResLike): void {
    const url = (req.url ?? "/").split("?")[0] ?? "/";

    // Preflight: answer before the real request so the browser may proceed.
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    // Attach CORS to every substantive response; returns res for chaining.
  const head = (status: number, headers: Record<string, string | number> = {}): ResLike => {
      res.writeHead(status, { ...CORS, ...headers });
      return res;
    };

    if (req.method === "POST" && url === "/op") {
      let body = "";
      req.on("data", (chunk) => {
        body += String(chunk);
      });
      req.on("end", () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          head(400).end();
          return;
        }
        applyServerOp(state, parseOp(parsed));
        scheduleSave();
        head(200, { "content-type": "application/json" }).end('{"ok":true}');
      });
      return;
    }

    if (req.method === "GET" && url === "/stream") {
      head(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "connection": "keep-alive",
      });
      res.write(": connected\n\n");
      clients.add(res);
      sendState(res); // initial snapshot so a late joiner is in sync
      req.on("close", () => clients.delete(res));
      return;
    }

    if (req.method === "GET" && url === "/state") {
      head(200, { "content-type": "application/json" }).end(encodeState(stateMessage(state)));
      return;
    }

    // Status JSON at both / (standalone server, no SPA) and /api (shared;
    // the Vite dev server owns / for the SPA, so clients use /api there).
    if (req.method === "GET" && (url === "/" || url === "/api")) {
      head(200, { "content-type": "application/json" }).end(
        JSON.stringify({ name: "darkmatter-server", state: stateMessage(state) }),
      );
      return;
    }

    head(404).end();
  };
}

// --- HTTP server ---

// A request handler bound to a state. `createRouter` produces one; both the
// standalone server and the Vite dev plugin serve it.
export type StateHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface ServerHandle {
  port: number;
  state: ServerState;
  close: () => Promise<void>;
}

export interface CreateServerOptions {
  port?: number;
  state?: ServerState;
  filePath?: string;
  saveDebounceMs?: number;
}

const DEFAULT_PORT = 8787;
const DEFAULT_SAVE_MS = 250;

// Build and bind the HTTP server. Returns the bound port and a close() that
// flushes any pending save.
export function createServer(opts: CreateServerOptions = {}): Promise<ServerHandle> {
  const state = opts.state ?? createServerState(16);
  const filePath = opts.filePath;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  function flushSave(): void {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (filePath) {
      try {
        writeFileSync(filePath, serializeState(state));
      } catch (err) {
        console.error("darkmatter-server: failed to save state:", err);
      }
    }
  }

  function scheduleSave(): void {
    if (!filePath || saveTimer !== null) return;
    saveTimer = setTimeout(flushSave, opts.saveDebounceMs ?? DEFAULT_SAVE_MS);
  }

  const clients = new Set<ResLike>();
  const handler = createRouter(state, { clients, scheduleSave });

  const server = http.createServer((req, res) => handler(req, res));

  return new Promise((resolve, reject) => {
    server.on("error", (err) => {
      console.error("darkmatter-server: bind failed:", err);
      reject(err);
    });
    server.listen(opts.port ?? DEFAULT_PORT, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : DEFAULT_PORT;
      resolve({
        port,
        state,
        close: () =>
          new Promise<void>((done) => {
            for (const res of clients) res.end();
            clients.clear();
            flushSave();
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

// CLI entry: node src/server/server.ts
export async function runServer(): Promise<void> {
  const port = Number(process.env.DARKMATTER_PORT ?? DEFAULT_PORT);
  const filePath = process.env.DARKMATTER_DATA;
  const loaded = filePath ? readStateFile(filePath) : null;
  const state = loaded
    ? ({ ...createServerState(1), ...loaded } as ServerState)
    : createServerState(16);
  const handle = await createServer({ port, state, filePath });
  console.log(
    `darkmatter-server listening on http://localhost:${handle.port} (N=${state.N}, revision=${state.revision})`,
  );
}

// Only run when executed directly, not when imported by tests.
const entryUrl = fileURLToPath(import.meta.url);
const isMain =
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === entryUrl;
if (isMain) {
  runServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

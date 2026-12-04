// Vite plugin: serve the darkmatter state server from the dev server.
//
// Mounts the state endpoints (/op, /stream, /state, and the /api status JSON)
// onto the Vite dev server so one command (`npm run dev`) starts everything
// and the browser talks to a single origin (no CORS). The router is the same
// pure handler the standalone server (`npm run server`) uses.

import { writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import {
  createRouter,
  createServerState,
  readStateFile,
  serializeState,
  type ServerState,
} from "./server.ts";

// Paths this plugin owns; everything else (including /) falls through to Vite.
const STATE_PATHS = new Set(["/op", "/stream", "/state", "/api"]);

export interface DarkMatterServerOptions {
  // Lattice size for a fresh (unpersisted) state.
  n?: number;
  // JSON file to persist the state to (debounced); null disables persistence.
  dataFile?: string | null;
  // Debounce window for the file write.
  saveDebounceMs?: number;
  // Prebuilt state (tests, advanced use).
  state?: ServerState;
}

export function cubeCanvasServer(options: DarkMatterServerOptions = {}): Plugin {
  const filePath = options.dataFile ?? null;
  const loaded = filePath ? readStateFile(filePath) : null;
  const state =
    options.state ??
    (loaded ? ({ ...createServerState(1), ...loaded } as ServerState) : createServerState(options.n ?? 16));

  const clients = new Set<ServerResponse>();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  function flushSave(): void {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!filePath) return;
    try {
      writeFileSync(filePath, serializeState(state));
    } catch (err) {
      console.error("darkmatter-server: failed to save state:", err);
    }
  }

  function scheduleSave(): void {
    if (!filePath || saveTimer !== null) return;
    saveTimer = setTimeout(flushSave, options.saveDebounceMs ?? 250);
  }

  const handler = createRouter(state, { clients, scheduleSave });

  return {
    name: "darkmatter:server",
    configureServer(server) {
      // Runs in the config phase, before Vite's own middleware is added, so
      // the state routes win over static-file serving.
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "/").split("?")[0] ?? "/";
        if (STATE_PATHS.has(path)) {
          handler(req, res);
          return;
        }
        next();
      });
      server.httpServer?.on("close", flushSave);
      server.config.logger.info("darkmatter server: state endpoints mounted (/op, /stream, /state, /api)");
    },
  };
}

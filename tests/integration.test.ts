// End-to-end test over real sockets: the HTTP server + the default fetch
// transport in src/client.ts. This is the one slice the pure unit tests cannot
// reach (they use mock req/res and an injected transport). It SKIPS on
// environments that forbid binding sockets (e.g. a hardened sandbox); on a
// normal machine it runs and proves the full round trip.
import { test } from "node:test";
import { strictEqual, deepEqual } from "node:assert";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, createServerState } from "../src/server/server.ts";
import { createStateClient } from "../src/client.ts";

test("real round trip: server + fetch transport", async (t) => {
  const dir = mkdtempSync(tmpdir() + "/cubecanvas-e2e-");
  const filePath = dir + "/state.json";
  let handle: Awaited<ReturnType<typeof createServer>>;
  try {
    handle = await createServer({
      port: 0,
      state: createServerState(16),
      filePath,
      saveDebounceMs: 20,
    });
  } catch {
    rmSync(dir, { recursive: true, force: true });
    t.skip("socket binding is not permitted in this environment");
    return;
  }

  const base = `http://127.0.0.1:${handle.port}`;
  const client = createStateClient({ base, baseDelayMs: 50 });

  let latest: { revision: number; n: number; cells: number[][] } | null = null;
  let connected = false;
  client.onState((m) => {
    latest = { revision: m.revision, n: m.n, cells: m.cells };
  });
  client.onStatus((c) => {
    connected = c;
  });
  client.connect();

  try {
    // Wait for the connection and the initial snapshot.
    await waitFor(() => connected && latest !== null, 2000);
    strictEqual(connected, true, "client should report connected");
    strictEqual(latest!.n, 16);
    deepEqual(latest!.cells, [], "initial snapshot is hollow");

    // Place a cube through the live client; the server echoes it back.
    client.send({ op: "place", cell: [3, 4, 5] });
    await waitFor(() => latest !== null && latest.cells.length === 1, 2000);
    deepEqual(latest!.cells, [[3, 4, 5]]);

    // A second toggle removes it.
    // Erasing the same cell removes it.
    client.send({ op: "erase", cell: [3, 4, 5] });
    await waitFor(() => latest !== null && latest.cells.length === 0, 2000);
    deepEqual(latest!.cells, []);

    // Confirm the server persisted to disk (debounced).
    client.send({ op: "place", cell: [3, 4, 5] });
    await waitFor(() => latest !== null && latest.cells.length === 1, 2000);
    await waitFor(() => existsSync(filePath), 1000);
    const saved = JSON.parse(readFileSync(filePath, "utf8"));
    strictEqual(saved.n, 16);
    deepEqual(saved.cells, ["3,4,5"]);

    // A direct HTTP state read agrees with the stream, and CORS is present.
    const res = await fetch(base + "/state");
    const direct = await res.json();
    deepEqual(direct.cells, [[3, 4, 5]]);
    strictEqual(res.headers.get("access-control-allow-origin"), "*");
  } finally {
    client.disconnect();
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Poll a predicate until true or timeout; throws on timeout.
async function waitFor(cond: () => boolean, ms: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!cond()) throw new Error("timed out waiting for condition");
}

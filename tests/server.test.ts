import { strictEqual, deepEqual, ok } from "node:assert";
import { test } from "node:test";
import {
  createServerState,
  applyServerOp,
  stateMessage,
  subscribe,
  serializeState,
  loadStateFromJSON,
  createRouter,
  type ReqLike,
  type ResLike,
} from "../src/server/server.ts";

// --- pure state machine ---

test("fresh state is hollow at the requested size", () => {
  const s = createServerState(8);
  strictEqual(s.N, 8);
  strictEqual(s.revision, 0);
  deepEqual(stateMessage(s), { type: "state", revision: 0, n: 8, cells: [] });
});

test("place adds a cell, erase removes it; both bump the revision and broadcast", () => {
  const s = createServerState(16);
  const seen: number[] = [];
  subscribe(s, (m) => seen.push(m.revision));

  const r1 = applyServerOp(s, { op: "place", cell: [1, 2, 3] });
  strictEqual(r1, 1);
  deepEqual(stateMessage(s).cells, [[1, 2, 3]]);

  const r2 = applyServerOp(s, { op: "erase", cell: [1, 2, 3] });
  strictEqual(r2, 2);
  deepEqual(stateMessage(s).cells, []);

  deepEqual(seen, [1, 2]);
});

test("place is idempotent; erase on an empty cell is a no-op state-wise", () => {
  const s = createServerState(16);
  applyServerOp(s, { op: "place", cell: [4, 4, 4] });
  applyServerOp(s, { op: "place", cell: [4, 4, 4] });
  deepEqual(stateMessage(s).cells, [[4, 4, 4]]);
  strictEqual(s.revision, 2);

  applyServerOp(s, { op: "erase", cell: [0, 0, 0] });
  deepEqual(stateMessage(s).cells, [[4, 4, 4]]);
  strictEqual(s.revision, 3);
});

test("reset clears all cells", () => {
  const s = createServerState(16);
  applyServerOp(s, { op: "place", cell: [0, 0, 0] });
  applyServerOp(s, { op: "place", cell: [5, 5, 5] });
  applyServerOp(s, { op: "reset" });
  deepEqual(stateMessage(s).cells, []);
  strictEqual(s.revision, 3);
});

test("setN changes the size and drops all cells", () => {
  const s = createServerState(16);
  applyServerOp(s, { op: "place", cell: [0, 0, 0] });
  applyServerOp(s, { op: "setN", n: 32 });
  strictEqual(s.N, 32);
  strictEqual(s.occupied.length, 32 * 32 * 32);
  deepEqual(stateMessage(s).cells, []);
});

test("out-of-bounds place/erase is ignored (no revision bump, no broadcast)", () => {
  const s = createServerState(4);
  const seen: number[] = [];
  subscribe(s, (m) => seen.push(m.revision));
  const before = s.revision;
  const r = applyServerOp(s, { op: "place", cell: [99, 0, 0] });
  strictEqual(r, before);
  deepEqual(seen, []);
  deepEqual(stateMessage(s).cells, []);
});

test("null op is a no-op", () => {
  const s = createServerState(16);
  const before = s.revision;
  applyServerOp(s, null);
  strictEqual(s.revision, before);
});

test("sync bumps the revision (a resync trigger)", () => {
  const s = createServerState(16);
  const before = s.revision;
  applyServerOp(s, { op: "sync" });
  strictEqual(s.revision, before + 1);
});

test("multiple listeners all receive the snapshot; unsubscribe works", () => {
  const s = createServerState(16);
  const a: number[] = [];
  const b: number[] = [];
  const unA = subscribe(s, (m) => a.push(m.revision));
  subscribe(s, (m) => b.push(m.revision));

  applyServerOp(s, { op: "place", cell: [0, 0, 0] });
  unA();
  applyServerOp(s, { op: "place", cell: [1, 0, 0] });

  deepEqual(a, [1]);
  deepEqual(b, [1, 2]);
});

// --- persistence round-trip ---

test("serializeState / loadStateFromJSON round-trips", () => {
  const s = createServerState(16);
  applyServerOp(s, { op: "place", cell: [0, 0, 0] });
  applyServerOp(s, { op: "place", cell: [15, 3, 7] });
  const json = serializeState(s);

  const loaded = loadStateFromJSON(json);
  strictEqual(loaded.N, 16);
  strictEqual(loaded.revision, 2);
  strictEqual(loaded.occupied[0], 1);
  strictEqual(loaded.occupied[(7 * 16 + 3) * 16 + 15], 1);
  strictEqual(Array.from(loaded.occupied).filter((v) => v === 1).length, 2);
});

test("loadStateFromJSON skips out-of-bounds coordinates", () => {
  const json = JSON.stringify({ n: 4, revision: 1, cells: ["0,0,0", "9,9,9", "-1,0,0", "abc"] });
  const loaded = loadStateFromJSON(json);
  strictEqual(loaded.N, 4);
  strictEqual(Array.from(loaded.occupied).filter((v) => v === 1).length, 1);
});

// --- HTTP router (pure, mock req/res) ---

function mockRes(): ResLike & {
  status: number | null;
  headers: Record<string, string | number> | null;
  body: string;
} {
  return {
    status: null,
    headers: null,
    body: "",
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers ?? {};
    },
    write(data) {
      this.body += data;
    },
    end(data) {
      if (data !== undefined) this.body += data;
    },
  };
}

function mockReq(method: string, url: string, body?: string): ReqLike & {
  fire(event: string, ...args: unknown[]): void;
  post(): void;
} {
  const handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
  return {
    method,
    url,
    on(event, cb) {
      (handlers[event] ??= []).push(cb as (...a: unknown[]) => void);
    },
    fire(event, ...args) {
      for (const cb of handlers[event] ?? []) cb(...args);
    },
    // convenience: deliver a POST body then signal end
    post() {
      if (body !== undefined) this.fire("data", body);
      this.fire("end");
    },
  };
}

function makeRouter() {
  const state = createServerState(16);
  const clients = new Set<ResLike>();
  let saved = 0;
  const handler = createRouter(state, { clients, scheduleSave: () => saved++ });
  return { state, clients, handler, saveCount: () => saved };
}

test("POST /op applies an op, schedules a save, and answers ok with CORS", () => {
  const { state, handler, saveCount } = makeRouter();
  const res = mockRes();
  const req = mockReq("POST", "/op", JSON.stringify({ op: "place", cell: [4, 5, 6] }));
  handler(req, res);
  req.post();

  strictEqual(res.status, 200);
  strictEqual(res.headers?.["access-control-allow-origin"], "*");
  strictEqual(JSON.parse(res.body).ok, true);
  deepEqual(stateMessage(state).cells, [[4, 5, 6]]);
  strictEqual(saveCount(), 1);
});

test("POST /op with a malformed body answers 400 and changes nothing", () => {
  const { state, handler } = makeRouter();
  const before = state.revision;
  const res = mockRes();
  const req = mockReq("POST", "/op", "{not json");
  handler(req, res);
  req.post();

  strictEqual(res.status, 400);
  strictEqual(state.revision, before);
});

test("GET /state returns the snapshot as JSON with CORS", () => {
  const { state, handler } = makeRouter();
  applyServerOp(state, { op: "place", cell: [1, 1, 1] });
  const res = mockRes();
  handler(mockReq("GET", "/state"), res);

  strictEqual(res.status, 200);
  strictEqual(res.headers?.["access-control-allow-origin"], "*");
  strictEqual(res.headers?.["content-type"], "application/json");
  const parsed = JSON.parse(res.body);
  deepEqual(parsed.cells, [[1, 1, 1]]);
});

test("GET /api and GET / return the status JSON with CORS", () => {
  const { state, handler } = makeRouter();
  applyServerOp(state, { op: "place", cell: [1, 1, 1] });
  for (const url of ["/api", "/"]) {
    const res = mockRes();
    handler(mockReq("GET", url), res);
    strictEqual(res.status, 200, url);
    strictEqual(res.headers?.["access-control-allow-origin"], "*", url);
    strictEqual(res.headers?.["content-type"], "application/json", url);
    const parsed = JSON.parse(res.body);
    strictEqual(parsed.name, "cubecanvas-server", url);
    deepEqual(parsed.state.cells, [[1, 1, 1]], url);
  }
});

test("GET /stream opens SSE, sends the initial snapshot, and tracks the client", () => {
  const { state, handler, clients } = makeRouter();
  const res = mockRes();
  const req = mockReq("GET", "/stream");
  handler(req, res);

  strictEqual(res.status, 200);
  strictEqual(res.headers?.["content-type"], "text/event-stream");
  ok(res.body.startsWith(": connected\n\n"), "banner first");
  // initial snapshot is a data: line
  const dataLine = res.body.split("\n\n").find((l) => l.startsWith("data:"))!;
  const msg = JSON.parse(dataLine.slice("data: ".length));
  strictEqual(msg.type, "state");
  ok(clients.has(res), "client registered");

  // a subsequent op broadcasts to the open client
  const before = res.body.length;
  applyServerOp(state, { op: "place", cell: [2, 2, 2] });
  strictEqual(res.body.length > before, true, "broadcast appended");

  // closing the request removes the client
  req.fire("close");
  ok(!clients.has(res), "client removed on close");
});

test("OPTIONS is answered 204 with CORS and does not hit the state", () => {
  const { state, handler } = makeRouter();
  const before = state.revision;
  const res = mockRes();
  handler(mockReq("OPTIONS", "/op"), res);

  strictEqual(res.status, 204);
  strictEqual(res.headers?.["access-control-allow-origin"], "*");
  strictEqual(res.headers?.["access-control-allow-methods"], "GET, POST, OPTIONS");
  strictEqual(state.revision, before);
});

test("unknown routes answer 404", () => {
  const { handler } = makeRouter();
  const res = mockRes();
  handler(mockReq("GET", "/nope"), res);
  strictEqual(res.status, 404);
});

test("query strings are stripped from the path", () => {
  const { handler } = makeRouter();
  const res = mockRes();
  handler(mockReq("GET", "/state?verbose=1"), res);
  strictEqual(res.status, 200, "query string should not break routing");
  strictEqual(res.headers?.["content-type"], "application/json");
});

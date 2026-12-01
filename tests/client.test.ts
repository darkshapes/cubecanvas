import { strictEqual, deepEqual } from "node:assert";
import { test } from "node:test";
import {
  createSseParser,
  createStateClient,
  type ClientTransport,
  type StateClient,
} from "../src/client.ts";
import type { ClientOp, StateMessage } from "../src/protocol.ts";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const state = (rev: number, n = 16): StateMessage => ({
  type: "state",
  revision: rev,
  n,
  cells: [],
});
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

// --- SSE parser ---

test("parser decodes a complete event from one chunk", () => {
  const p = createSseParser();
  const out = p.feed(enc('data: ' + JSON.stringify(state(1)) + "\n\n"));
  deepEqual(out, [state(1)]);
});

test("parser is empty when no event terminator has arrived", () => {
  const p = createSseParser();
  deepEqual(p.feed(enc("data: ")), []);
  deepEqual(p.feed(enc(JSON.stringify(state(1)) + "\n")), []);
  deepEqual(p.feed(enc("\n")), [state(1)]);
});

test("parser handles an event split across chunks", () => {
  const p = createSseParser();
  const full = "data: " + JSON.stringify({ ...state(2), cells: [[1, 1, 1]] }) + "\n\n";
  const half = Math.floor(full.length / 2);
  const a = p.feed(enc(full.slice(0, half)));
  const b = p.feed(enc(full.slice(half)));
  deepEqual(a, []);
  deepEqual(b, [{ ...state(2), cells: [[1, 1, 1]] }]);
});

test("parser handles multiple events in one chunk and across chunks", () => {
  const p = createSseParser();
  const out = p.feed(
    enc(
      "data: " + JSON.stringify(state(1)) + "\n\ndata: " + JSON.stringify(state(2)) + "\n\nda",
    ),
  );
  deepEqual(out.map((m) => m.revision), [1, 2]);
  const rest = p.feed(enc("ta: " + JSON.stringify(state(3)) + "\n\n"));
  deepEqual(rest.map((m) => m.revision), [3]);
});

test("parser skips malformed data blocks without breaking later ones", () => {
  const p = createSseParser();
  const out = p.feed(
    enc(
      "data: {not json}\n\n" + // malformed
        "data: " + JSON.stringify(state(5)) + "\n\n",
    ),
  );
  deepEqual(out.map((m) => m.revision), [5]);
});

test("parser ignores comment lines and connection banners", () => {
  const p = createSseParser();
  const out = p.feed(enc(": connected\n\ndata: " + JSON.stringify(state(7)) + "\n\n"));
  deepEqual(out.map((m) => m.revision), [7]);
});

// --- client orchestrator (fake transport) ---

type Behavior = { kind: "fail" } | { kind: "open"; messages: StateMessage[] };

function makeFake(behaviors: Behavior[]): {
  transport: ClientTransport;
  openCount: () => number;
  sent: { base: string; op: ClientOp }[];
  signals: AbortSignal[];
} {
  let idx = 0;
  let opens = 0;
  const sent: { base: string; op: ClientOp }[] = [];
  const signals: AbortSignal[] = [];
  const transport: ClientTransport = {
    sendOp: async (base, op) => {
      sent.push({ base, op });
    },
    openStream: (base, signal, push, onOpen) => {
      opens++;
      signals.push(signal);
      const b = behaviors[Math.min(idx, behaviors.length - 1)]!;
      idx++;
      return new Promise<void>((resolve, reject) => {
        if (b.kind === "fail") {
          setTimeout(reject, 0);
        } else {
          onOpen();
          for (const m of b.messages) push(enc("data: " + JSON.stringify(m) + "\n\n"));
          // stays open: never settles, representing a live connection
        }
      });
    },
  };
  return { transport, openCount: () => opens, sent, signals };
}

test("client connects, reports connected, and delivers state", async () => {
  const fake = makeFake([{ kind: "open", messages: [state(1), state(2)] }]);
  const client = createStateClient({ base: "http://x", transport: fake.transport });

  const received: number[] = [];
  const statuses: boolean[] = [];
  client.onState((m) => received.push(m.revision));
  client.onStatus((c) => statuses.push(c));

  client.connect();
  await tick(5);

  strictEqual(client.connected, true);
  deepEqual(received, [1, 2]);
  deepEqual(statuses, [true]);
  strictEqual(fake.openCount(), 1);
  client.disconnect();
  deepEqual(statuses, [true, false]);
});

test("client forwards local operations to the server", async () => {
  const fake = makeFake([{ kind: "open", messages: [] }]);
  const client = createStateClient({ base: "http://base", transport: fake.transport });
  client.connect();
  await tick(5);

  client.send({ op: "toggle", x: 2, y: 3, z: 4 });
  client.send({ op: "reset" });
  await tick(5);

  deepEqual(fake.sent, [
    { base: "http://base", op: { op: "toggle", x: 2, y: 3, z: 4 } },
    { base: "http://base", op: { op: "reset" } },
  ]);
  client.disconnect();
});

test("client reconnects with backoff after a failed connection", async () => {
  const fake = makeFake([{ kind: "fail" }, { kind: "open", messages: [state(9)] }]);
  const client = createStateClient({
    base: "http://x",
    transport: fake.transport,
    baseDelayMs: 20,
  });
  const received: number[] = [];
  const statuses: boolean[] = [];
  client.onState((m) => received.push(m.revision));
  client.onStatus((c) => statuses.push(c));

  client.connect();
  // First attempt fails, then a reconnect is scheduled after ~20ms.
  await tick(50);

  strictEqual(client.connected, true, "should be connected after reconnect");
  strictEqual(fake.openCount(), 2, "should have opened twice (fail + retry)");
  deepEqual(received, [9]);
  // statuses: initial connect is true only after open; a failure flips false
  strictEqual(statuses.includes(true), true);
  client.disconnect();
});

test("client stops reconnecting after disconnect", async () => {
  const fake = makeFake([{ kind: "fail" }]);
  const client = createStateClient({
    base: "http://x",
    transport: fake.transport,
    baseDelayMs: 10,
  });
  client.connect();
  await tick(5);
  client.disconnect();
  await tick(30); // well past the reconnect delay
  strictEqual(fake.openCount(), 1, "no reconnect after disconnect");
  strictEqual(client.connected, false);
});

test("client aborts the in-flight stream on disconnect", async () => {
  const fake = makeFake([{ kind: "open", messages: [] }]);
  const client = createStateClient({ base: "http://x", transport: fake.transport });
  client.connect();
  await tick(5);
  const signal = fake.signals[0]!;
  strictEqual(signal.aborted, false);
  client.disconnect();
  strictEqual(signal.aborted, true);
});

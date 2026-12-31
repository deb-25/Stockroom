import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app, prisma } from "../src/app";

let server: Server;
let base: string;

before(async () => {
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise((ok) => server.close(ok));
  await prisma.$disconnect();
});

test("healthz answers ok when the database is up, and needs no x-user", async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { status: string; time: string };
  assert.equal(body.status, "ok");
  assert.ok(!Number.isNaN(Date.parse(body.time)));
});

test("healthz does not change the stock of an item", async () => {
  // Item exclusivo deste teste: os outros testes rodam ao mesmo tempo e não mexem nele.
  const itemId = `health-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stock = async () =>
    ((await (await fetch(`${base}/api/v1/stock?itemId=${itemId}&siteId=loja-health`)).json()) as { onHand: number }).onHand;

  const created = await fetch(`${base}/api/v1/movements`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": "pedro" },
    body: JSON.stringify({ itemId, siteId: "loja-health", type: "RECEIPT", quantity: 7 }),
  });
  assert.equal(created.status, 201);
  assert.equal(await stock(), 7);

  await fetch(`${base}/healthz`);
  await fetch(`${base}/healthz`);
  assert.equal(await stock(), 7);
});

test("healthz answers 503 when the database does not respond", async () => {
  const db = prisma as unknown as { $queryRaw: unknown };
  const original = db.$queryRaw;
  db.$queryRaw = async () => {
    throw new Error("database is down");
  };
  try {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { status: "database_unavailable" });
  } finally {
    db.$queryRaw = original;
  }
});

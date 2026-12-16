import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app, prisma } from "../src/app";

let server: Server;
let base: string;

// Cada teste usa um item novo, porque movimentos nunca podem ser apagados.
const newItem = () => `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const SITE = "loja-1";

const post = (body: object, user = "pedro") =>
  fetch(`${base}/api/v1/movements`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": user },
    body: JSON.stringify(body),
  });

const onHand = async (itemId: string) =>
  ((await (await fetch(`${base}/api/v1/stock?itemId=${itemId}&siteId=${SITE}`)).json()) as { onHand: number }).onHand;

before(async () => {
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

test("o estoque é a soma dos movimentos", async () => {
  const itemId = newItem();
  assert.equal((await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 10 })).status, 201);
  assert.equal((await post({ itemId, siteId: SITE, type: "ISSUE", quantity: 3 })).status, 201);
  assert.equal(await onHand(itemId), 7);
});

test("cada movimento guarda quem fez e quando", async () => {
  const itemId = newItem();
  const res = await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 5 }, "ana");
  const movement = (await res.json()) as { actor: string; createdAt: string };
  assert.equal(movement.actor, "ana");
  assert.ok(!Number.isNaN(Date.parse(movement.createdAt)));
});

test("a API não tem rota para editar ou apagar", async () => {
  const itemId = newItem();
  const created = (await (await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 5 })).json()) as { id: number };
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    const res = await fetch(`${base}/api/v1/movements/${created.id}`, { method });
    assert.equal(res.status, 405, `${method} deveria ser recusado`);
  }
  assert.equal(await onHand(itemId), 5);
});

test("o banco também recusa editar ou apagar um movimento", async () => {
  const itemId = newItem();
  const created = (await (await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 5 })).json()) as { id: number };
  await assert.rejects(prisma.$executeRaw`UPDATE "Movement" SET "quantity" = 999 WHERE "id" = ${created.id}`);
  await assert.rejects(prisma.$executeRaw`DELETE FROM "Movement" WHERE "id" = ${created.id}`);
  assert.equal(await onHand(itemId), 5);
});

test("o estoque nunca fica negativo", async () => {
  const itemId = newItem();
  await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 2 });
  assert.equal((await post({ itemId, siteId: SITE, type: "ISSUE", quantity: 3 })).status, 409);
  assert.equal(await onHand(itemId), 2);
});

test("ajuste precisa de motivo", async () => {
  const itemId = newItem();
  assert.equal((await post({ itemId, siteId: SITE, type: "ADJUSTMENT", quantity: -1 })).status, 400);
});

test("50 pedidos ao mesmo tempo não perdem entradas nem passam de zero", async () => {
  const itemId = newItem();
  await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 100 });
  const results = await Promise.all(
    Array.from({ length: 50 }, () => post({ itemId, siteId: SITE, type: "ISSUE", quantity: 3 }))
  );
  const accepted = results.filter((r) => r.status === 201).length;
  const refused = results.filter((r) => r.status === 409).length;
  assert.equal(accepted + refused, 50);
  assert.equal(accepted, 33); // 100 / 3 = 33 saídas cabem
  assert.equal(await onHand(itemId), 100 - accepted * 3); // = 1, igual à soma dos aceitos
});

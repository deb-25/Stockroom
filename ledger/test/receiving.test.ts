import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { app, prisma } from "../src/app";

let server: Server;
let base: string;

const newItem = () => `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const SITE = "armazem-1";

const send = (path: string, body: object, user: string | null = "pedro") =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) },
    body: JSON.stringify(body),
  });

// Cria um pedido com UMA linha e devolve o id da linha.
async function newOrder(orderedQty: number) {
  const itemId = newItem();
  const res = await send("/api/v1/purchase-orders", {
    supplier: "Fornecedor Teste",
    siteId: SITE,
    lines: [{ itemId, orderedQty }],
  });
  assert.equal(res.status, 201);
  const order = (await res.json()) as { id: number; lines: { id: number }[] };
  return { orderId: order.id, lineId: order.lines[0].id, itemId };
}

const receive = (lineId: number, quantity: number, extra: object = {}) =>
  send("/api/v1/receipts", { lineId, quantity, batchNo: "L-001", expiry: "2027-06-30", ...extra });

const getOrder = async (orderId: number) =>
  (await (await fetch(`${base}/api/v1/purchase-orders/${orderId}`)).json()) as {
    lines: { orderedQty: number; receivedQty: number; openQty: number }[];
  };

const stock = async (itemId: string) =>
  ((await (await fetch(`${base}/api/v1/stock?itemId=${itemId}&siteId=${SITE}`)).json()) as { onHand: number }).onHand;

before(async () => {
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

test("receber 3 de 5 salva e mostra 2 ainda em aberto", async () => {
  const { orderId, lineId, itemId } = await newOrder(5);
  const res = await receive(lineId, 3);
  assert.equal(res.status, 201);
  const body = (await res.json()) as { line: { receivedQty: number; openQty: number } };
  assert.equal(body.line.receivedQty, 3);
  assert.equal(body.line.openQty, 2);

  const order = await getOrder(orderId);
  assert.equal(order.lines[0].openQty, 2);
  // A mercadoria recebida entrou no estoque (ledger).
  assert.equal(await stock(itemId), 3);
});

test("receber além do pedido é recusado e nada muda", async () => {
  const { orderId, lineId, itemId } = await newOrder(5);
  assert.equal((await receive(lineId, 3)).status, 201);

  const over = await receive(lineId, 3); // 3 + 3 = 6 > 5
  assert.equal(over.status, 409);

  const order = await getOrder(orderId);
  assert.equal(order.lines[0].receivedQty, 3);
  assert.equal(await stock(itemId), 3);
});

test("entregas parciais podem completar o pedido, mas não passar dele", async () => {
  const { orderId, lineId } = await newOrder(5);
  assert.equal((await receive(lineId, 3)).status, 201);
  assert.equal((await receive(lineId, 2)).status, 201);
  assert.equal((await getOrder(orderId)).lines[0].openQty, 0);
  assert.equal((await receive(lineId, 1)).status, 409);
});

test("lote e validade são obrigatórios", async () => {
  const { lineId } = await newOrder(5);
  assert.equal((await receive(lineId, 1, { batchNo: "" })).status, 400);
  assert.equal((await receive(lineId, 1, { expiry: undefined })).status, 400);
  assert.equal((await receive(lineId, 1, { expiry: "não é data" })).status, 400);
});

test("linha inexistente dá 404 e sem x-user dá 401", async () => {
  assert.equal((await receive(999999999, 1)).status, 404);
  const { lineId } = await newOrder(5);
  const res = await send("/api/v1/receipts", { lineId, quantity: 1, batchNo: "L", expiry: "2027-01-01" }, null);
  assert.equal(res.status, 401);
});

test("50 entregas ao mesmo tempo nunca passam do total pedido", async () => {
  const { orderId, lineId, itemId } = await newOrder(20);
  const results = await Promise.all(Array.from({ length: 50 }, () => receive(lineId, 1)));
  const accepted = results.filter((r) => r.status === 201).length;
  assert.equal(accepted, 20);
  assert.equal(results.filter((r) => r.status === 409).length, 30);
  assert.equal((await getOrder(orderId)).lines[0].receivedQty, 20);
  assert.equal(await stock(itemId), 20);
});

test("pedido inexistente dá 404 e quantidade zero ou negativa dá 400", async () => {
  const res = await fetch(`${base}/api/v1/purchase-orders/999999999`);
  assert.equal(res.status, 404);

  const { lineId } = await newOrder(5);
  assert.equal((await receive(lineId, 0)).status, 400);
  assert.equal((await receive(lineId, -2)).status, 400);
});

test("pedido sem linhas ou com quantidade inválida é recusado (400)", async () => {
  const semLinhas = await send("/api/v1/purchase-orders", { supplier: "F", siteId: SITE, lines: [] });
  assert.equal(semLinhas.status, 400);

  const qtdInvalida = await send("/api/v1/purchase-orders", {
    supplier: "F",
    siteId: SITE,
    lines: [{ itemId: newItem(), orderedQty: 0 }],
  });
  assert.equal(qtdInvalida.status, 400);
});

test("receber um item não muda o estoque de outro item do mesmo pedido", async () => {
  const itemA = newItem();
  const itemB = newItem();
  const res = await send("/api/v1/purchase-orders", {
    supplier: "F",
    siteId: SITE,
    lines: [
      { itemId: itemA, orderedQty: 10 },
      { itemId: itemB, orderedQty: 10 },
    ],
  });
  const order = (await res.json()) as { lines: { id: number }[] };

  assert.equal((await receive(order.lines[0].id, 4)).status, 201);
  assert.equal(await stock(itemA), 4);
  assert.equal(await stock(itemB), 0);
});

test("lote com validade vencida é recusado (400) e nada é recebido", async () => {
  const { orderId, lineId, itemId } = await newOrder(5);

  const vencido = await receive(lineId, 2, { expiry: "2020-01-01" });
  assert.equal(vencido.status, 400);

  // nada mudou: pedido segue todo em aberto e o estoque continua zerado
  assert.equal((await getOrder(orderId)).lines[0].openQty, 5);
  assert.equal(await stock(itemId), 0);

  // com validade futura funciona normalmente
  assert.equal((await receive(lineId, 2, { expiry: "2030-01-01" })).status, 201);
});

test("quantidade gigante e lote com nome enorme dão 400 (e não erro 500)", async () => {
  const { orderId, lineId } = await newOrder(5);

  const gigante = await receive(lineId, 3_000_000_000);
  assert.equal(gigante.status, 400);

  const loteLongo = await receive(lineId, 1, { batchNo: "L".repeat(51) });
  assert.equal(loteLongo.status, 400);

  // nada foi recebido
  assert.equal((await getOrder(orderId)).lines[0].openQty, 5);

  // um lote com 50 caracteres ainda é aceito
  assert.equal((await receive(lineId, 1, { batchNo: "L".repeat(50) })).status, 201);
});

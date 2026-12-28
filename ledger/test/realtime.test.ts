import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type Socket } from "socket.io-client";
import { app, prisma } from "../src/app";
import { attachRealtime, type StockUpdate } from "../src/realtime";

let server: Server;
let base: string;

const newItem = () => `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const SITE = "loja-rt";

const post = (body: object) =>
  fetch(`${base}/api/v1/movements`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-user": "pedro" },
    body: JSON.stringify(body),
  });

const stockOf = async (itemId: string) =>
  ((await (await fetch(`${base}/api/v1/stock?itemId=${itemId}&siteId=${SITE}`)).json()) as { onHand: number }).onHand;

// Abre uma "tela" (cliente Socket.io) e guarda tudo que ela recebe.
async function openScreen() {
  const socket: Socket = connect(base, { transports: ["websocket"] });
  const received: StockUpdate[] = [];
  socket.on("stock:update", (u: StockUpdate) => received.push(u));
  await new Promise<void>((ok) => socket.on("connect", () => ok()));
  return { socket, received };
}

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout esperando o aviso em tempo real");
    await new Promise((r) => setTimeout(r, 20));
  }
};

before(async () => {
  server = createServer(app);
  attachRealtime(server);
  await new Promise<void>((ok) => server.listen(0, ok));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.close();
  server.closeAllConnections();
  await prisma.$disconnect();
});

test("um movimento feito numa tela aparece nas duas telas abertas, sem refresh", async () => {
  const itemId = newItem();
  const telaA = await openScreen();
  const telaB = await openScreen();

  assert.equal((await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 12 })).status, 201);
  await waitFor(() => telaA.received.some((u) => u.itemId === itemId) && telaB.received.some((u) => u.itemId === itemId));

  assert.equal(telaA.received.find((u) => u.itemId === itemId)!.onHand, 12);
  assert.equal(telaB.received.find((u) => u.itemId === itemId)!.onHand, 12);

  telaA.socket.close();
  telaB.socket.close();
});

test("50 entradas e saídas ao mesmo tempo: estoque = soma dos movimentos e a tela termina certa", async () => {
  const itemId = newItem();
  const tela = await openScreen();

  // estoque inicial de 100 para as saídas nunca ficarem negativas
  assert.equal((await post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 100 })).status, 201);

  // 50 pedidos ao mesmo tempo: 30 entradas de 3 e 20 saídas de 2
  const pedidos = Array.from({ length: 50 }, (_, i) =>
    i < 30
      ? post({ itemId, siteId: SITE, type: "RECEIPT", quantity: 3 })
      : post({ itemId, siteId: SITE, type: "ISSUE", quantity: 2 })
  );
  const respostas = await Promise.all(pedidos);
  assert.ok(respostas.every((r) => r.status === 201), "todos os 50 pedidos deviam ser aceitos");

  // o estoque tem que ser exatamente a soma de todos os movimentos gravados
  const movimentos = (await (await fetch(`${base}/api/v1/movements?itemId=${itemId}`)).json()) as {
    quantity: number;
  }[];
  assert.equal(movimentos.length, 51);
  const soma = movimentos.reduce((total, m) => total + m.quantity, 0);
  assert.equal(soma, 100 + 30 * 3 - 20 * 2); // 150
  assert.equal(await stockOf(itemId), soma);

  // a tela, no fim, mostra o mesmo número (o aviso do movimento mais novo)
  await waitFor(() => tela.received.filter((u) => u.itemId === itemId).length >= 51);
  const avisos = tela.received.filter((u) => u.itemId === itemId);
  const ultimo = avisos.reduce((a, b) => (b.movementId > a.movementId ? b : a));
  assert.equal(ultimo.onHand, soma);

  tela.socket.close();
});

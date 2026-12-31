import express, { Request, Response } from "express";
import { PrismaClient, MovementType } from "@prisma/client";
import path from "node:path";
import { announceStock } from "./realtime";

export const prisma = new PrismaClient();
export const app = express();
app.use(express.json());
// Tela simples do estoque (public/index.html), para ver as mudanças ao vivo.
app.use(express.static(path.join(process.cwd(), "public")));

// GET /healthz  -> o Render (ou qualquer pessoa) pergunta "você está vivo?".
// Responde 200 se o servidor e o banco funcionam, e 503 se o banco não responde.
app.get("/healthz", async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return res.json({ status: "ok", time: new Date().toISOString() });
  } catch {
    return res.status(503).json({ status: "database_unavailable" });
  }
});

// Depois que um movimento foi gravado, calcula o estoque e avisa as telas abertas.
async function announceFromDb(itemId: string, siteId: string, movementId: number) {
  const sum = await prisma.movement.aggregate({ _sum: { quantity: true }, where: { itemId, siteId } });
  announceStock({ itemId, siteId, onHand: sum._sum.quantity ?? 0, movementId });
}

const TYPES: string[] = ["RECEIPT", "ISSUE", "ADJUSTMENT"];

// POST /api/v1/movements  -> registra um movimento (só cria, nunca altera).
app.post("/api/v1/movements", async (req: Request, res: Response) => {
  // Quem está fazendo vem no cabeçalho "x-user" (o login real é de outra tarefa).
  const actor = req.header("x-user")?.trim();
  const { itemId, siteId, type, quantity, reason } = req.body ?? {};

  if (!actor) return res.status(401).json({ error: "Header x-user is required" });
  if (typeof itemId !== "string" || !itemId || typeof siteId !== "string" || !siteId) {
    return res.status(400).json({ error: "itemId and siteId are required" });
  }
  if (!TYPES.includes(type)) {
    return res.status(400).json({ error: "type must be RECEIPT, ISSUE or ADJUSTMENT" });
  }
  if (!Number.isInteger(quantity) || quantity === 0) {
    return res.status(400).json({ error: "quantity must be a non-zero integer" });
  }
  if (type !== "ADJUSTMENT" && quantity < 0) {
    return res.status(400).json({ error: "quantity must be positive for RECEIPT and ISSUE" });
  }
  if (type === "ADJUSTMENT" && (typeof reason !== "string" || !reason.trim())) {
    return res.status(400).json({ error: "reason is required for ADJUSTMENT" });
  }

  // Saída vira número negativo; entrada e ajuste usam o sinal enviado.
  const signed = type === "ISSUE" ? -quantity : quantity;

  try {
    const movement = await prisma.$transaction(
      async (tx) => {
        // Fila por item+local: dois pedidos ao mesmo tempo esperam um ao outro,
        // então ninguém perde entrada e o saldo não passa de zero (R11 e R13).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${itemId + ":" + siteId}))`;

        const sum = await tx.movement.aggregate({
          _sum: { quantity: true },
          where: { itemId, siteId },
        });
        const onHand = sum._sum.quantity ?? 0;
        if (onHand + signed < 0) throw new Error("NEGATIVE_STOCK");

        return tx.movement.create({
          data: {
            itemId,
            siteId,
            quantity: signed,
            type: type as MovementType,
            reason: reason ?? null,
            actor,
          },
        });
      },
      { maxWait: 15000, timeout: 15000 }
    );
    await announceFromDb(itemId, siteId, movement.id);
    return res.status(201).json(movement);
  } catch (e) {
    if (e instanceof Error && e.message === "NEGATIVE_STOCK") {
      return res.status(409).json({ error: "Stock cannot go below zero" });
    }
    console.error(e);
    return res.status(500).json({ error: "Internal error" });
  }
});

// GET /api/v1/stock?itemId=...&siteId=...  -> estoque = soma dos movimentos.
app.get("/api/v1/stock", async (req: Request, res: Response) => {
  const itemId = req.query.itemId;
  const siteId = req.query.siteId;
  if (typeof itemId !== "string" || !itemId) {
    return res.status(400).json({ error: "itemId is required" });
  }
  const site = typeof siteId === "string" && siteId ? siteId : null;
  const where = site ? { itemId, siteId: site } : { itemId };
  const sum = await prisma.movement.aggregate({ _sum: { quantity: true }, where });
  return res.json({ itemId, siteId: site, onHand: sum._sum.quantity ?? 0 });
});

// GET /api/v1/movements?itemId=...  -> histórico (quem, quando, quanto).
app.get("/api/v1/movements", async (req: Request, res: Response) => {
  const itemId = req.query.itemId;
  if (typeof itemId !== "string" || !itemId) {
    return res.status(400).json({ error: "itemId is required" });
  }
  const rows = await prisma.movement.findMany({ where: { itemId }, orderBy: { id: "asc" } });
  return res.json(rows);
});

// ---------- Recebimento contra pedido de compra (BRD R14 a R17) ----------

// Mostra a linha com quanto ainda está em aberto (pedido - recebido).
const lineView = (l: { id: number; itemId: string; orderedQty: number; receivedQty: number }) => ({
  id: l.id,
  itemId: l.itemId,
  orderedQty: l.orderedQty,
  receivedQty: l.receivedQty,
  openQty: l.orderedQty - l.receivedQty,
});

// POST /api/v1/purchase-orders  -> cria um pedido de compra com suas linhas (R14).
app.post("/api/v1/purchase-orders", async (req: Request, res: Response) => {
  const actor = req.header("x-user")?.trim();
  const { supplier, siteId, lines } = req.body ?? {};

  if (!actor) return res.status(401).json({ error: "Header x-user is required" });
  if (typeof supplier !== "string" || !supplier.trim() || typeof siteId !== "string" || !siteId.trim()) {
    return res.status(400).json({ error: "supplier and siteId are required" });
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    return res.status(400).json({ error: "lines must be a non-empty list" });
  }
  for (const l of lines) {
    if (typeof l?.itemId !== "string" || !l.itemId || !Number.isInteger(l?.orderedQty) || l.orderedQty <= 0) {
      return res.status(400).json({ error: "each line needs itemId and a positive integer orderedQty" });
    }
  }

  const order = await prisma.purchaseOrder.create({
    data: {
      supplier: supplier.trim(),
      siteId: siteId.trim(),
      createdBy: actor,
      lines: { create: lines.map((l: { itemId: string; orderedQty: number }) => ({ itemId: l.itemId, orderedQty: l.orderedQty })) },
    },
    include: { lines: { orderBy: { id: "asc" } } },
  });
  return res.status(201).json({ ...order, lines: order.lines.map(lineView) });
});

// GET /api/v1/purchase-orders/:id  -> mostra o pedido e quanto falta chegar.
app.get("/api/v1/purchase-orders/:id", async (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(404).json({ error: "Purchase order not found" });
  const order = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: { lines: { orderBy: { id: "asc" } } },
  });
  if (!order) return res.status(404).json({ error: "Purchase order not found" });
  return res.json({ ...order, lines: order.lines.map(lineView) });
});

// Limites de segurança do recebimento.
const MAX_RECEIPT_QTY = 1_000_000;
const MAX_BATCH_LEN = 50;

// POST /api/v1/receipts  -> recebe uma entrega (parcial ou total) de uma linha do pedido.
app.post("/api/v1/receipts", async (req: Request, res: Response) => {
  const actor = req.header("x-user")?.trim();
  const { lineId, quantity, batchNo, expiry } = req.body ?? {};

  if (!actor) return res.status(401).json({ error: "Header x-user is required" });
  if (!Number.isInteger(lineId)) return res.status(400).json({ error: "lineId must be an integer" });
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return res.status(400).json({ error: "quantity must be a positive integer" });
  }
  // O banco guarda a quantidade como inteiro de 32 bits: um número gigante daria erro 500.
  if (quantity > MAX_RECEIPT_QTY) {
    return res.status(400).json({ error: `quantity must be at most ${MAX_RECEIPT_QTY}` });
  }
  // R17: lote e validade são obrigatórios em toda linha recebida.
  if (typeof batchNo !== "string" || !batchNo.trim()) {
    return res.status(400).json({ error: "batchNo is required" });
  }
  if (batchNo.trim().length > MAX_BATCH_LEN) {
    return res.status(400).json({ error: `batchNo must have at most ${MAX_BATCH_LEN} characters` });
  }
  const expiryDate = typeof expiry === "string" ? new Date(expiry) : new Date(NaN);
  if (Number.isNaN(expiryDate.getTime())) {
    return res.status(400).json({ error: "expiry is required (use a date like 2027-06-30)" });
  }
  // Lote com validade já vencida não pode entrar no estoque (BRD R17).
  if (expiryDate.getTime() <= Date.now()) {
    return res.status(400).json({ error: "expiry must be a future date" });
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Um único comando soma a entrega SÓ SE ainda couber no pedido (R16).
      // Como a conta e a checagem acontecem juntas dentro do banco, duas entregas
      // ao mesmo tempo não conseguem passar do total pedido.
      const changed = await tx.$executeRaw`
        UPDATE "PurchaseOrderLine"
           SET "receivedQty" = "receivedQty" + ${quantity}::int
         WHERE "id" = ${lineId}::int
           AND "receivedQty" + ${quantity}::int <= "orderedQty"`;

      if (changed === 0) {
        const exists = await tx.purchaseOrderLine.findUnique({ where: { id: lineId } });
        throw new Error(exists ? "OVER_RECEIPT" : "LINE_NOT_FOUND");
      }

      const line = await tx.purchaseOrderLine.findUniqueOrThrow({
        where: { id: lineId },
        include: { order: true },
      });
      const receipt = await tx.receipt.create({
        data: { lineId, quantity, batchNo: batchNo.trim(), expiry: expiryDate, actor },
      });
      // A mercadoria entra no estoque: vira um movimento RECEIPT no ledger.
      const movement = await tx.movement.create({
        data: { itemId: line.itemId, siteId: line.order.siteId, quantity, type: "RECEIPT", actor },
      });
      return { receipt, line: lineView(line), movement, siteId: line.order.siteId };
    });
    await announceFromDb(result.line.itemId, result.siteId, result.movement.id);
    return res.status(201).json({ receipt: result.receipt, line: result.line });
  } catch (e) {
    if (e instanceof Error && e.message === "OVER_RECEIPT") {
      return res.status(409).json({ error: "Receiving more than was ordered is not allowed" });
    }
    if (e instanceof Error && e.message === "LINE_NOT_FOUND") {
      return res.status(404).json({ error: "Purchase order line not found" });
    }
    console.error(e);
    return res.status(500).json({ error: "Internal error" });
  }
});

// Não existe rota para editar ou apagar: quem tentar recebe erro 405.
const refuse = (_req: Request, res: Response) => {
  res
    .status(405)
    .set("Allow", "GET, POST")
    .json({ error: "Movements are immutable. Correct a mistake with a new reversing movement." });
};
app.put("/api/v1/movements/:id", refuse);
app.patch("/api/v1/movements/:id", refuse);
app.delete("/api/v1/movements/:id", refuse);
app.put("/api/v1/movements", refuse);
app.patch("/api/v1/movements", refuse);
app.delete("/api/v1/movements", refuse);

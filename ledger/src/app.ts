import express, { Request, Response } from "express";
import { PrismaClient, MovementType } from "@prisma/client";

export const prisma = new PrismaClient();
export const app = express();
app.use(express.json());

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

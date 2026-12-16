-- CreateEnum
CREATE TYPE "MovementType" AS ENUM ('RECEIPT', 'ISSUE', 'ADJUSTMENT');

-- CreateTable
CREATE TABLE "Movement" (
    "id" SERIAL NOT NULL,
    "itemId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "type" "MovementType" NOT NULL,
    "reason" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Movement_itemId_siteId_idx" ON "Movement"("itemId", "siteId");

-- Trava do ledger: o próprio banco recusa editar ou apagar um movimento.
-- Correção de erro = novo movimento com o sinal contrário (BRD R10).
CREATE FUNCTION movement_is_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Movement is immutable: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER movement_no_update_delete
BEFORE UPDATE OR DELETE ON "Movement"
FOR EACH ROW EXECUTE FUNCTION movement_is_immutable();

CREATE TRIGGER movement_no_truncate
BEFORE TRUNCATE ON "Movement"
FOR EACH STATEMENT EXECUTE FUNCTION movement_is_immutable();

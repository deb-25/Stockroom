import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";

// O que a tela recebe quando o estoque de um item muda.
export type StockUpdate = {
  itemId: string;
  siteId: string;
  onHand: number; // estoque atual = soma dos movimentos
  movementId: number; // id do movimento que causou a mudança (tela ignora avisos mais velhos)
};

let io: Server | null = null;

// Liga o Socket.io ao servidor HTTP. Chamado uma vez, ao iniciar o servidor.
export function attachRealtime(httpServer: HttpServer): Server {
  io = new Server(httpServer, { cors: { origin: "*" } });
  return io;
}

// Avisa todas as telas abertas. Sem Socket.io ligado (ex.: nos testes antigos) não faz nada.
export function announceStock(update: StockUpdate): void {
  io?.emit("stock:update", update);
}

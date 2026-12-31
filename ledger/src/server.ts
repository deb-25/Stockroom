import { createServer } from "node:http";
import { app } from "./app";
import { attachRealtime } from "./realtime";

const port = Number(process.env.PORT ?? 3000);
// O Socket.io precisa do servidor HTTP "de baixo" do Express.
const httpServer = createServer(app);
attachRealtime(httpServer);
httpServer.listen(port, () => console.log(`Ledger API on http://localhost:${port}`));

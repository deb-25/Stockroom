# StockRoom - stock ledger, receiving and live stock

Back end for StockRoom Phase 1 (Greenkettle Pharmacy Group). It keeps the stock of every item in every shop as an **append-only ledger**, lets the warehouse **receive goods against a purchase order** (part deliveries allowed, over-receipt refused), and **pushes stock changes to open screens** in real time.

Stack: Node 22, TypeScript, Express 5, Prisma 6, PostgreSQL 16 (Docker), Socket.io, node:test.

## How it works

- **Ledger.** Every change of stock is a *movement* (item, site, quantity, type, actor, time). Stock on hand is never stored: it is the sum of the movements.
- **Nothing is edited or deleted.** The API has no PUT/PATCH/DELETE routes (405) and database triggers block UPDATE, DELETE and TRUNCATE on the movement table. A correction is a new ADJUSTMENT movement with a reason.
- **ISSUE is stored as a negative number**, so a plain SUM gives the stock.
- **Stock never goes below zero (409).** A lock per item and site (`pg_advisory_xact_lock`) makes parallel requests wait for each other, so no entry is lost.
- **Receiving against a purchase order (BRD R14-R17).** Part receipts are normal; open quantity = ordered - received. A receipt above the ordered quantity is refused (409). One conditional `UPDATE` does the sum and the check together, so 50 simultaneous receipts cannot pass the total; a database CHECK is a second guard. Batch number and a future expiry date are required (400 otherwise). Every receipt also creates a RECEIPT movement in the ledger.
- **Live stock.** After each movement or receipt the API emits `stock:update` over Socket.io with `{ itemId, siteId, onHand, movementId }`. The page at `/` shows the number and updates without a refresh.

## API

All write routes need the header `x-user` (the actor; 401 if missing).

| Method | Route | What it does |
| --- | --- | --- |
| POST | `/api/v1/movements` | Register a movement (RECEIPT, ISSUE, ADJUSTMENT) |
| GET | `/api/v1/stock?itemId=&siteId=` | Stock on hand (sum of movements) |
| GET | `/api/v1/movements?itemId=` | Movement history (who, when, how much) |
| POST | `/api/v1/purchase-orders` | Create a purchase order with lines |
| GET | `/api/v1/purchase-orders/:id` | Order with received and open quantity per line |
| POST | `/api/v1/receipts` | Receive a delivery (part or full) against an order line |

Socket.io event: `stock:update`.

Health check: `GET /healthz` answers 200 when the server and the database work, and 503 when the database does not respond.

Live demo: https://stockroom-ledger.onrender.com (free plan: the first visit after a pause can take about a minute).

## Run it

You need Node 22 and Docker.

```
cd ledger
cp .env.example .env
```

Open `.env` and replace `choose-a-password` with a password of your own, in both lines (the file is not committed). Then:

```
docker compose up -d
npm install
npx prisma generate
npm run db:migrate
npm run dev
```

Open http://localhost:3000 in two browser tabs. Register a movement in one tab and the stock number changes in the other one.

## Tests

```
npm test
```

23 tests: ledger rules, receiving rules, real time, and the health check. They include 50 requests at the same time on one item: no entry is lost, stock stays at or above zero, stock equals the sum of the movements, and the screen ends on the same number.

## Folders

- `src/app.ts` - routes and rules
- `src/realtime.ts` - Socket.io
- `src/server.ts` - starts the server
- `prisma/` - schema and SQL migrations (including the immutability triggers)
- `public/index.html` - live stock screen
- `test/` - automatic tests

# Stock movement ledger

Append-only stock ledger for StockRoom. Every change is a movement (item, site, quantity, type, actor, timestamp). Stock on hand is never stored; it is the sum of the movements.

## Rules

- Movements cannot be edited or deleted: the API has no PUT/PATCH/DELETE routes (405) and database triggers block UPDATE/DELETE/TRUNCATE.
- ISSUE movements are stored as negative numbers, so a simple SUM gives the stock.
- Stock never goes below zero (409). A lock per item+site keeps parallel requests safe.
- Corrections are new ADJUSTMENT movements (a reason is required).

## API

- `POST /api/v1/movements` (header `x-user` is the actor)
- `GET /api/v1/stock?itemId=&siteId=`
- `GET /api/v1/movements?itemId=`

## Run

```
cd ledger
docker compose up -d
npm install
npx prisma generate
npm run db:migrate
npm test
```

The database URL goes in a local `.env` file (not committed): `DATABASE_URL="postgresql://stockroom:stockroom_dev@localhost:5432/stockroom"` (use the password from docker-compose.yml).

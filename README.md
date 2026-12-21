# Stockroom
LogicVeda first project
# StockRoom
Stock control system for Greenkettle Pharmacy Group (LogicVeda).

## Run locally
1. Install Node 22 and Docker Desktop.
2. Copy api/.env.example to api/.env
3. Start the database and Redis: docker compose up -d
4. API: cd api, npm install, npm run dev (http://localhost:4000/api/v1/health)
5. Web: cd web, npm install, npm run dev (http://localhost:5173)


import "dotenv/config";
import express from "express";

const app = express();

const PORT = Number(process.env.PORT) || 4000;

// Middleware
app.use(express.json());

// Health check endpoint
app.get("/api/v1/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    success: true,
    message: "Stockroom API is running successfully!",
    timestamp: new Date().toISOString(),
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`Stockroom API running at http://localhost:${PORT}`);
});

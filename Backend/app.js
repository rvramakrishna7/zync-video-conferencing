/**
 * app.js — The entry point of the entire backend.
 */

import "dotenv/config"; // Loads .env variables into process.env
import connectDB from "./src/config/db.js";
import { createApp } from "./src/app.js";

const { httpServer } = createApp();

// ─── Start Server ─────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 5000;

const start = async () => {
  await connectDB(); // Wait for DB connection before accepting any traffic
  httpServer.listen(PORT,"0.0.0.0", () => {
    console.log(`🚀 Zync server running on http://localhost:${PORT}`);
  });
};

start();

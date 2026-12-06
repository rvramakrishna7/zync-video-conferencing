/**
 * src/app.js: Builds the Express app, HTTP server and Socket.IO server.
 * Kept separate from app.js so tests can create the app without starting it.
 */

import express from "express";
import { createServer } from "http";
import cors from "cors";

import { corsOrigin } from "./config/cors.js";

import { initSocket } from "./socket/signaling.js";

import authRoutes from "./routes/auth.routes.js";
import roomRoutes from "./routes/room.routes.js";
import userRoutes from "./routes/user.routes.js";
import rtcRoutes from "./routes/rtc.routes.js";

export const createApp = () => {
  // ─── App Setup ────────────────────────────────────────────────────────────────

  const app = express();

  const httpServer = createServer(app);
  const io = initSocket(httpServer);

  // ─── Middleware ───────────────────────────────────────────────────────────────

  // Hosted on Render behind its proxy; req.ip is the fallback key for rate limits
  // (see routes/auth.routes.js, which prefers Cloudflare's CF-Connecting-IP).
  app.set("trust proxy", 1);

  app.use(cors({ origin: corsOrigin, credentials: true }));

  // Limit body size so one request cannot tie up the server.
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: true, limit: "100kb" }));

  // ─── Routes ───────────────────────────────────────────────────────────────────

  // Health check 
  app.get("/", (req, res) => {
    res.json({ success: true, message: "Zync API is running 🚀" });
  });

  // Mount route modules 
  app.use("/api/auth", authRoutes);
  app.use("/api/rooms", roomRoutes);
  app.use("/api/users", userRoutes);
  app.use("/api/rtc", rtcRoutes);

  // ─── 404 Handler ─────────────────────────────────────────────────────────────

  /**
   * If a request reaches here, none of the routes above matched.
   */
  app.use((req, res) => {
    res.status(404).json({ success: false, message: "Route not found" });
  });

  // ─── Global Error Handler ─────────────────────────────────────────────────────

  app.use((err, req, res, next) => {
    // Mongoose validation errors (bad email, short password) are the client's mistake.
    if (err.name === "ValidationError" || err.name === "CastError") {
      return res.status(400).json({ success: false, message: err.message });
    }
    console.error("Unhandled error:", err.stack);
    res.status(err.status || 500).json({
      success: false,
      // Only show the message for expected client errors; hide internals on 500s.
      message: err.status && err.status < 500 ? err.message : "Internal server error",
    });
  });

  return { app, httpServer, io };
};

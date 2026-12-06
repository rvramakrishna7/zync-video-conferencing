/**
 * auth.routes.js 
 */

import { Router } from "express";
import rateLimit from "express-rate-limit";
import { register, login, googleAuth, getMe } from "../controllers/auth.controller.js";
import { protect } from "../middleware/auth.middleware.js";

const router = Router();

// Render sits behind Cloudflare, which sets CF-Connecting-IP to the real client address
// and overwrites any value the client sends. Fall back to req.ip (local dev, tests).
const clientKey = (req) => req.headers["cf-connecting-ip"] || req.ip;

// Slows down password guessing and account spam: 20 failed attempts per 15 minutes per client.
// Successful sign-ins do not count, so a real user is never locked out.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: clientKey,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please try again in a few minutes." },
});

// Public routes — no auth required
router.post("/register", authLimiter, register);
router.post("/login", authLimiter, login);
router.post("/google", authLimiter, googleAuth);


router.get("/me", protect, getMe);

export default router;

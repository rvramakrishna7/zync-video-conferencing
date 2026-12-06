/**
 * rtc.routes.js: ICE servers for WebRTC.
 *
 * STUN finds a direct path between two browsers. When a network blocks direct paths
 * (mobile data, office firewalls, symmetric NAT), the call needs a TURN server to relay
 * the media. TURN details live in env vars, so they are only given to logged-in users.
 */

import { Router } from "express";
import { protect } from "../middleware/auth.middleware.js";

const router = Router();

const STUN = { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] };

router.get("/ice-servers", protect, (req, res) => {
  const iceServers = [STUN];

  // TURN_URLS is a comma-separated list, e.g. "turn:a.example.com:80,turns:a.example.com:443"
  const urls = (process.env.TURN_URLS || "").split(",").map((u) => u.trim()).filter(Boolean);
  if (urls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({
      urls,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL,
    });
  }

  res.json({ success: true, iceServers });
});

export default router;

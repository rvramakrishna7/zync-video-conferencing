/**
 * Security tests. Needs a MongoDB at TEST_MONGO_URI (default mongodb://127.0.0.1:27017/zync_test).
 * Run: npm test
 */

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import jwt from "jsonwebtoken";
import { io as ioClient } from "socket.io-client";

process.env.JWT_SECRET = "test-secret";
process.env.GROQ_API_KEY = "test-key";
process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.CLIENT_URL = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const { default: User } = await import("../src/models/User.model.js");
const { default: Room } = await import("../src/models/Room.model.js");

let app, httpServer, io, port;
const realFetch = globalThis.fetch;

const tokenFor = (user) => jwt.sign({ id: user._id }, process.env.JWT_SECRET);

before(async () => {
  await mongoose.connect(process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/zync_test");
  ({ app, httpServer, io } = createApp());
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  port = httpServer.address().port;
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise((resolve) => io.close(resolve));
});

beforeEach(async () => {
  globalThis.fetch = realFetch;
  await User.deleteMany({});
  await Room.deleteMany({});
});

// Each test gets its own client IP so the auth rate limiter does not leak between tests.
let ipCounter = 1;
const freshIp = () => `10.0.0.${ipCounter++}`;

// ── Google sign-in ─────────────────────────────────────────────────────────────

const stubGoogle = ({ aud, email, emailVerified = "true", sub = "google-sub-1", ok = true }) => {
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/tokeninfo")) {
      return new Response(JSON.stringify(ok ? { aud, azp: aud, sub, email, email_verified: emailVerified, expires_in: "3599" } : { error: "invalid_token" }), { status: ok ? 200 : 400 });
    }
    if (u.startsWith("https://www.googleapis.com/oauth2/v3/userinfo")) {
      return new Response(JSON.stringify({ sub, email, name: "Google Name", picture: "https://example.com/p.png" }), { status: 200 });
    }
    return realFetch(url, opts);
  };
};

test("google login rejects a request that only claims an email (no Google token)", async () => {
  await User.create({ name: "Victim", email: "victim@example.com", password: "secret123" });
  const res = await request(app).post("/api/auth/google").set("X-Forwarded-For", freshIp())
    .send({ googleId: "attacker", email: "victim@example.com", name: "x" });
  assert.equal(res.status, 401);
  assert.equal(res.body.token, undefined);
});

test("google login rejects a token issued to another app", async () => {
  stubGoogle({ aud: "someone-else.apps.googleusercontent.com", email: "victim@example.com" });
  const res = await request(app).post("/api/auth/google").set("X-Forwarded-For", freshIp())
    .send({ accessToken: "tok" });
  assert.equal(res.status, 401);
});

test("google login rejects an unverified email", async () => {
  stubGoogle({ aud: process.env.GOOGLE_CLIENT_ID, email: "victim@example.com", emailVerified: "false" });
  const res = await request(app).post("/api/auth/google").set("X-Forwarded-For", freshIp())
    .send({ accessToken: "tok" });
  assert.equal(res.status, 401);
});

test("google login rejects a token Google says is invalid", async () => {
  stubGoogle({ ok: false });
  const res = await request(app).post("/api/auth/google").set("X-Forwarded-For", freshIp())
    .send({ accessToken: "bad" });
  assert.equal(res.status, 401);
});

test("google login works with a valid token and takes identity from Google", async () => {
  stubGoogle({ aud: process.env.GOOGLE_CLIENT_ID, email: "real@example.com", sub: "g-123" });
  const res = await request(app).post("/api/auth/google").set("X-Forwarded-For", freshIp())
    .send({ accessToken: "tok", email: "victim@example.com", googleId: "attacker" });
  assert.equal(res.status, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.email, "real@example.com");
  assert.equal(res.body.user.googleId, "g-123");
});

// ── Login input and rate limiting ─────────────────────────────────────────────

test("login rejects non-string credentials (NoSQL operator injection)", async () => {
  await User.create({ name: "A", email: "a@example.com", password: "secret123" });
  const res = await request(app).post("/api/auth/login").set("X-Forwarded-For", freshIp())
    .send({ email: { $ne: null }, password: "secret123" });
  assert.equal(res.status, 400);
});

test("login is rate limited per client", async () => {
  const ip = freshIp();
  let last;
  for (let i = 0; i < 21; i++) {
    last = await request(app).post("/api/auth/login").set("X-Forwarded-For", ip)
      .send({ email: "nobody@example.com", password: "wrongpass" });
  }
  assert.equal(last.status, 429);
});

// ── Room codes ───────────────────────────────────────────────────────────────

const makeHostAndRoom = async () => {
  const host = await User.create({ name: "Host", email: "host@example.com", password: "secret123" });
  const room = await Room.create({ host: host._id, participants: [{ user: host._id, name: host.name }] });
  return { host, room };
};

test("room lookup does not treat the code as a regex", async () => {
  await makeHostAndRoom();
  const res = await request(app).get("/api/rooms/.*");
  assert.notEqual(res.status, 200);
  const res2 = await request(app).get("/api/rooms/" + encodeURIComponent("(a+)+$"));
  assert.notEqual(res2.status, 200);
});

test("room lookup still works with the real code in any letter case", async () => {
  const { room } = await makeHostAndRoom();
  const res = await request(app).get(`/api/rooms/${room.roomCode.toLowerCase()}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.room.roomCode, room.roomCode);
});

// ── Summary ownership ─────────────────────────────────────────────────────────

test("summary cannot be written by someone who was not in the meeting", async () => {
  const { room } = await makeHostAndRoom();
  const stranger = await User.create({ name: "S", email: "s@example.com", password: "secret123" });
  const res = await request(app).post(`/api/rooms/${room.roomCode}/summary`)
    .set("Authorization", `Bearer ${tokenFor(stranger)}`).send({ transcript: ["x: hi"] });
  assert.equal(res.status, 403);
  const after = await Room.findById(room._id);
  assert.equal(after.summary, null);
});

test("summary works for the host", async () => {
  const { host, room } = await makeHostAndRoom();
  const res = await request(app).post(`/api/rooms/${room.roomCode}/summary`)
    .set("Authorization", `Bearer ${tokenFor(host)}`).send({ transcript: [] });
  assert.equal(res.status, 200);
  assert.ok(res.body.summary);
});

// ── User profile exposure ─────────────────────────────────────────────────────

test("another user's profile does not expose their email", async () => {
  const a = await User.create({ name: "A", email: "a@example.com", password: "secret123" });
  const b = await User.create({ name: "B", email: "b@example.com", password: "secret123" });
  const res = await request(app).get(`/api/users/${b._id}`).set("Authorization", `Bearer ${tokenFor(a)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, undefined);
  assert.equal(res.body.user.name, "B");
});

// ── CORS ─────────────────────────────────────────────────────────────────────

test("CORS rejects a lookalike origin that only contains the preview domain", async () => {
  const res = await request(app).get("/").set("Origin", "https://x-rvramakrishna7s-projects.vercel.app.evil.com");
  assert.equal(res.headers["access-control-allow-origin"], undefined);
});

test("CORS allows a real Vercel preview origin", async () => {
  const origin = "https://zync-abc123-rvramakrishna7s-projects.vercel.app";
  const res = await request(app).get("/").set("Origin", origin);
  assert.equal(res.headers["access-control-allow-origin"], origin);
});

// ── Socket.IO ────────────────────────────────────────────────────────────────

const connect = (token) =>
  new Promise((resolve, reject) => {
    const s = ioClient(`http://127.0.0.1:${port}`, { auth: token ? { token } : {}, transports: ["websocket"], reconnection: false, forceNew: true });
    s.on("connect", () => resolve(s));
    s.on("connect_error", (err) => { s.close(); reject(err); });
  });

const waitFor = (socket, event, ms = 400) =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    socket.once(event, (data) => { clearTimeout(t); resolve(data); });
  });

const joinRoom = (socket, roomId) =>
  new Promise((resolve) => {
    socket.once("room-participants", resolve);
    socket.once("join-error", () => resolve(null));
    socket.emit("join-room", { roomId });
  });

test("socket refuses a connection without a valid token", async () => {
  await assert.rejects(connect(null));
  await assert.rejects(connect("not-a-jwt"));
});

test("socket refuses to join a room that does not exist", async () => {
  const { host } = await makeHostAndRoom();
  const s = await connect(tokenFor(host));
  const joined = await joinRoom(s, "doesNotExist");
  assert.equal(joined, null);
  s.close();
});

test("socket uses the server-side identity, and chat only reaches joined members", async () => {
  const { host, room } = await makeHostAndRoom();
  const guest = await User.create({ name: "Guest", email: "g@example.com", password: "secret123" });
  const outsiderUser = await User.create({ name: "Outsider", email: "o@example.com", password: "secret123" });

  const h = await connect(tokenFor(host));
  const g = await connect(tokenFor(guest));
  const o = await connect(tokenFor(outsiderUser));
  await joinRoom(h, room.roomCode);
  await joinRoom(g, room.roomCode);

  // The joiner is recorded as a participant, so they may request the summary later.
  const saved = await Room.findById(room._id);
  assert.ok(saved.participants.some((p) => String(p.user) === String(guest._id)));

  // A member's message carries their real name, not the one they typed in the payload.
  const got = waitFor(h, "receive-message");
  g.emit("send-message", { roomId: room.roomCode, message: "hello", sender: "Host (spoofed)" });
  const msg = await got;
  assert.equal(msg.message, "hello");
  assert.equal(msg.sender, "Guest");

  // Someone who never joined cannot post into the room.
  const leaked = waitFor(h, "receive-message");
  o.emit("send-message", { roomId: room.roomCode, message: "spam", sender: "x" });
  assert.equal(await leaked, null);

  // Someone outside the room cannot send WebRTC offers to a member.
  const offer = waitFor(h, "offer");
  o.emit("offer", { targetSocketId: h.id, offer: { type: "offer", sdp: "x" } });
  assert.equal(await offer, null);

  // Members can still signal each other.
  const offer2 = waitFor(h, "offer");
  g.emit("offer", { targetSocketId: h.id, offer: { type: "offer", sdp: "x" } });
  assert.ok(await offer2);

  h.close(); g.close(); o.close();
});

// ── ICE servers ──────────────────────────────────────────────────────────────

test("ICE servers need a login and include TURN only when configured", async () => {
  const u = await User.create({ name: "U", email: "u@example.com", password: "secret123" });
  assert.equal((await request(app).get("/api/rtc/ice-servers")).status, 401);

  let res = await request(app).get("/api/rtc/ice-servers").set("Authorization", `Bearer ${tokenFor(u)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.iceServers.length, 1);

  process.env.TURN_URLS = "turn:turn.example.com:80";
  process.env.TURN_USERNAME = "user";
  process.env.TURN_CREDENTIAL = "pass";
  res = await request(app).get("/api/rtc/ice-servers").set("Authorization", `Bearer ${tokenFor(u)}`);
  delete process.env.TURN_URLS; delete process.env.TURN_USERNAME; delete process.env.TURN_CREDENTIAL;
  assert.equal(res.body.iceServers.length, 2);
  assert.deepEqual(res.body.iceServers[1].urls, ["turn:turn.example.com:80"]);
});

/**
 * signaling.js — The WebRTC Signaling Server
 *
 * Every socket must log in with the same JWT as the REST API. Who you are comes from
 * that token (socket.data.user), never from the event payload, and every room event
 * is checked against the one room this socket has joined (socket.data.roomId).
 */

import { Server } from "socket.io";
import jwt from "jsonwebtoken";

import User from "../models/User.model.js";
import { corsOrigin } from "../config/cors.js";
import { findRoomByCode } from "../utils/roomCode.js";

// Tracks which users are in which room: { roomId: [{ socketId, userId, name }] }
const roomParticipants = {};

const MAX_MESSAGE_LENGTH = 1000;
const MAX_EMOJI_LENGTH = 16;

export const initSocket = (httpServer) => {
  const io = new Server(httpServer, {
    cors: {
      origin: corsOrigin,
      methods: ["GET", "POST"],
    },
  });

  // ── HANDSHAKE AUTH ───────────────────────────────────────────────────────────
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== "string" || !token) throw new Error("missing token");

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select("name");
      if (!user) throw new Error("unknown user");

      socket.data.user = { id: user._id.toString(), name: user.name };
      next();
    } catch {
      next(new Error("Unauthorized"));
    }
  });

  // Is targetSocketId in the same meeting as this socket?
  const sameRoom = (socket, targetSocketId) => {
    if (!socket.data.roomId || typeof targetSocketId !== "string") return false;
    const target = io.sockets.sockets.get(targetSocketId);
    return Boolean(target) && target.data.roomId === socket.data.roomId;
  };

  const leaveCurrentRoom = (socket) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    socket.leave(roomId);
    socket.data.roomId = null;

    if (!roomParticipants[roomId]) return;
    roomParticipants[roomId] = roomParticipants[roomId].filter((p) => p.socketId !== socket.id);
    socket.to(roomId).emit("user-left", { socketId: socket.id });

    // Clean up empty rooms from memory
    if (roomParticipants[roomId].length === 0) delete roomParticipants[roomId];
  };

  io.on("connection", (socket) => {
    const { id: userId, name } = socket.data.user;

    // ── JOIN ROOM ────────────────────────────────────────────────────────────
    socket.on("join-room", async ({ roomId } = {}) => {
      try {
        const room = await findRoomByCode(roomId);
        if (!room || !room.isActive) {
          socket.emit("join-error", { message: "Room not found or meeting has ended" });
          return;
        }

        // One meeting per socket: leaving first also stops duplicate entries on a rejoin.
        leaveCurrentRoom(socket);

        // Record the participant, so they can request the meeting summary later.
        const alreadyIn = room.participants.some((p) => p.user?.toString() === userId);
        if (!alreadyIn) {
          room.participants.push({ user: userId, name, joinedAt: new Date() });
          await room.save();
        }

        const code = room.roomCode;
        socket.data.roomId = code;
        socket.join(code);

        if (!roomParticipants[code]) roomParticipants[code] = [];
        roomParticipants[code].push({ socketId: socket.id, userId, name });

        // Tell everyone else in the room that a new user joined
        socket.to(code).emit("user-joined", {
          socketId: socket.id,
          userId,
          name,
          participants: roomParticipants[code],
        });

        // Send the new user the current list of participants (so they can initiate offers to each)
        socket.emit("room-participants", roomParticipants[code]);
      } catch (err) {
        console.error("join-room failed:", err.message);
        socket.emit("join-error", { message: "Could not join the room" });
      }
    });

    // ── WebRTC SIGNALING EVENTS ───────────────────────────────────────────────
    // Forwarded only to one target, and only if both sockets are in the same meeting.

    socket.on("offer", ({ targetSocketId, offer } = {}) => {
      if (!sameRoom(socket, targetSocketId)) return;
      io.to(targetSocketId).emit("offer", { offer, fromSocketId: socket.id, fromName: name });
    });

    socket.on("answer", ({ targetSocketId, answer } = {}) => {
      if (!sameRoom(socket, targetSocketId)) return;
      io.to(targetSocketId).emit("answer", { answer, fromSocketId: socket.id });
    });

    socket.on("ice-candidate", ({ targetSocketId, candidate } = {}) => {
      if (!sameRoom(socket, targetSocketId)) return;
      io.to(targetSocketId).emit("ice-candidate", { candidate, fromSocketId: socket.id });
    });

    // ── CHAT ─────────────────────────────────────────────────────────────────

    socket.on("send-message", ({ message } = {}) => {
      const roomId = socket.data.roomId;
      if (!roomId || typeof message !== "string") return;

      const text = message.trim().slice(0, MAX_MESSAGE_LENGTH);
      if (!text) return;

      // Broadcast to everyone in the room INCLUDING the sender (io.to vs socket.to)
      io.to(roomId).emit("receive-message", {
        message: text,
        sender: name,
        timestamp: new Date().toISOString(),
      });
    });

    // ── RAISE HAND ────────────────────────────────────────────────────────────

    socket.on("raise-hand", () => {
      if (!socket.data.roomId) return;
      socket.to(socket.data.roomId).emit("hand-raised", { userId, name });
    });

    socket.on("lower-hand", () => {
      if (!socket.data.roomId) return;
      socket.to(socket.data.roomId).emit("hand-lowered", { userId, name });
    });

    // ── EMOJI REACTIONS ───────────────────────────────────────────────────────

    socket.on("send-reaction", ({ emoji } = {}) => {
      if (!socket.data.roomId) return;
      if (typeof emoji !== "string" || !emoji || emoji.length > MAX_EMOJI_LENGTH) return;
      io.to(socket.data.roomId).emit("receive-reaction", { emoji, name, socketId: socket.id });
    });

    // ── DISCONNECT ────────────────────────────────────────────────────────────

    socket.on("disconnect", () => {
      leaveCurrentRoom(socket);
    });
  });

  return io;
};

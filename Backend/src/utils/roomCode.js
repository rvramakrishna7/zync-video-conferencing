/**
 * utils/roomCode.js — Safe room lookup by code.
 */

import Room from "../models/Room.model.js";

// Room codes are 10 characters from the nanoid alphabet in Room.model.js (letters and digits only).
const ROOM_CODE = /^[A-Za-z0-9]{1,20}$/;

export const isValidRoomCode = (code) => typeof code === "string" && ROOM_CODE.test(code);

/**
 * Case-insensitive match on the room code. The code is checked against ROOM_CODE first,
 * so it can only contain letters and digits and is safe to put in a regex.
 * Returns a Mongoose query, or null when the code is not valid.
 */
export const findRoomByCode = (code) => {
  if (!isValidRoomCode(code)) return null;
  return Room.findOne({ roomCode: { $regex: `^${code}$`, $options: "i" } });
};

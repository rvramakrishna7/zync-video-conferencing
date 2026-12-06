/**
 * config/cors.js — One origin check shared by Express and Socket.IO.
 */

// Vercel preview URLs for this account look like https://<name>-rvramakrishna7s-projects.vercel.app
const VERCEL_PREVIEW = /^https:\/\/[a-z0-9-]+-rvramakrishna7s-projects\.vercel\.app$/;

export const isAllowedOrigin = (origin) => {
  const allowed = [
    process.env.CLIENT_URL,
    "http://localhost:5173",
    "https://zync-video-conferencing.vercel.app",
  ].filter(Boolean);

  return allowed.includes(origin) || VERCEL_PREVIEW.test(origin);
};

// Works as the `origin` option of both the cors package and Socket.IO.
export const corsOrigin = (origin, callback) => {
  // Requests with no Origin header (curl, server to server) are not browser cross-origin requests.
  if (!origin) return callback(null, true);
  callback(null, isAllowedOrigin(origin));
};

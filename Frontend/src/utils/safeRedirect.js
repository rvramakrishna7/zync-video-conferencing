/**
 * utils/safeRedirect.js
 *
 * The login page sends people back to ?redirect=<path> after sign-in. Only allow a path
 * inside this app: "//evil.com" or "/\\evil.com" would be read by the browser as another site.
 */
export const safeRedirect = (value) => {
  if (typeof value !== "string") return "/";

  let path;
  try {
    path = decodeURIComponent(value);
  } catch {
    return "/";
  }

  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return "/";
  return path;
};

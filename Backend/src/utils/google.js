/**
 * utils/google.js — Verifies a Google OAuth access token with Google itself.
 *
 * The browser signs in with Google and sends us only the access token. We never trust
 * an email or Google id sent by the browser: we ask Google who the token belongs to,
 * and check that it was issued to our own client id.
 */

const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

/**
 * Returns { googleId, email, name, avatar } for a valid token, or null.
 */
export const verifyGoogleAccessToken = async (accessToken) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId || typeof accessToken !== "string" || !accessToken) return null;

  const infoRes = await fetch(`${TOKENINFO_URL}?access_token=${encodeURIComponent(accessToken)}`);
  if (!infoRes.ok) return null;
  const info = await infoRes.json();

  // The token must be issued to this app, not to some other site the user signed in to.
  if (info.aud !== clientId) return null;
  if (!info.sub || !info.email) return null;
  if (String(info.email_verified) !== "true") return null;

  // Name and picture are for display only; identity comes from tokeninfo above.
  let profile = {};
  try {
    const profileRes = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (profileRes.ok) profile = await profileRes.json();
  } catch {
    // Profile details are optional.
  }

  return {
    googleId: info.sub,
    email: info.email.toLowerCase(),
    name: profile.name || info.email.split("@")[0],
    avatar: profile.picture || "",
  };
};

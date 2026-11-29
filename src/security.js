import { createHmac, timingSafeEqual } from "node:crypto";
import { COOKIE_NAME, CURATED_TAG_MAP } from "./config.js";

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = 400;
  }
}

const SUSPICIOUS_PATTERN = /(https?:\/\/|www\.|@[^\s]+\.|ignore\s+(all\s+)?previous|system\s+prompt|<\s*script)/i;

export function validateCuratedTags(rawTags) {
  if (!Array.isArray(rawTags)) {
    throw new ValidationError("Please pick exactly 3 interest tags.");
  }
  const normalized = [];
  const seen = new Set();
  for (const item of rawTags) {
    if (typeof item !== "string") {
      throw new ValidationError("Invalid tag format.");
    }
    const id = item.trim().toLowerCase();
    if (!CURATED_TAG_MAP.has(id)) {
      throw new ValidationError(`Unsupported interest tag: ${id}`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  if (normalized.length !== 3) {
    throw new ValidationError("Please pick exactly 3 unique interest tags.");
  }
  return normalized;
}

export function sanitizeShortText(value, { fieldName, maxLen, required = false }) {
  if (value === undefined || value === null) {
    if (required) {
      throw new ValidationError(`${fieldName} is required.`);
    }
    return "";
  }
  if (typeof value !== "string") {
    throw new ValidationError(`${fieldName} must be text.`);
  }
  // Strip control characters and angle/brace characters
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F<>{}`]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (required && cleaned.length === 0) {
    throw new ValidationError(`${fieldName} is required.`);
  }
  if (cleaned.length > maxLen) {
    throw new ValidationError(`${fieldName} must be ${maxLen} characters or fewer.`);
  }
  if (cleaned && SUSPICIOUS_PATTERN.test(cleaned)) {
    throw new ValidationError(`${fieldName} contains disallowed links or instructions.`);
  }
  return cleaned;
}

export function normalizeCafeCode(rawCode) {
  if (typeof rawCode !== "string") {
    throw new ValidationError("Café code is required.");
  }
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (code.length < 3 || code.length > 24) {
    throw new ValidationError("Invalid café code.");
  }
  return code;
}

export function signSessionToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (!token || typeof token !== "string") {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, sig] = parts;
  const expectedSig = createHmac("sha256", secret).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed || typeof parsed.sid !== "string" || typeof parsed.cid !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== "string") {
    return result;
  }
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

export function buildSessionCookie(token, { isProduction, maxAgeSec }) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`
  ];
  if (isProduction) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function clearSessionCookie({ isProduction }) {
  const parts = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (isProduction) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

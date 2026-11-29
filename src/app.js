import express from "express";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COOKIE_NAME,
  CURATED_TAGS,
  SESSION_EXTEND_MS,
  SESSION_TTL_MS
} from "./config.js";
import {
  buildSessionCookie,
  clearSessionCookie,
  normalizeCafeCode,
  parseCookies,
  sanitizeShortText,
  signSessionToken,
  validateCuratedTags,
  ValidationError,
  verifySessionToken
} from "./security.js";
import { MatchService } from "./services/matchService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "public");

function logEvent(level, message, meta = {}) {
  // Never log alias, seat_hint, or raw cookies
  console.log(
    JSON.stringify({
      severity: level,
      message,
      timestamp: new Date().toISOString(),
      ...meta
    })
  );
}

export function createApp({ config, store, gemini }) {
  const app = express();
  const matchService = new MatchService({ store, gemini });

  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  // Security headers for browser protection
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:"
    );
    next();
  });

  app.use(express.static(PUBLIC_DIR));

  async function requireSession(req, res) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[COOKIE_NAME];
    const parsed = verifySessionToken(token, config.sessionSecret);
    if (!parsed) {
      res.status(401).json({ error: "No active café session. Please check in first." });
      return null;
    }
    const [session, cafe] = await Promise.all([
      store.getSession(parsed.cid, parsed.sid),
      store.getCafeByCode(parsed.cid)
    ]);
    if (!session || !cafe) {
      res.setHeader("Set-Cookie", clearSessionCookie({ isProduction: config.isProduction }));
      res.status(401).json({ error: "Your café session expired or ended. Please check in again." });
      return null;
    }
    return { session, cafe };
  }

  app.get("/healthz", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.get("/api/tags", (_req, res) => {
    res.json({ tags: CURATED_TAGS });
  });

  app.get("/api/cafes", async (_req, res, next) => {
    try {
      const cafes = await store.listCafes();
      res.json({ cafes });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/checkin", async (req, res, next) => {
    try {
      const code = normalizeCafeCode(req.body?.cafe_code);
      const cafe = await store.getCafeByCode(code);
      if (!cafe) {
        return res.status(404).json({ error: "Café code not found. Try ROAST42, BREW88, or FILTER7." });
      }

      const tags = validateCuratedTags(req.body?.tags);
      const alias = sanitizeShortText(req.body?.alias, {
        fieldName: "First name or alias",
        maxLen: 24,
        required: true
      });
      const seatHint = sanitizeShortText(req.body?.seat_hint, {
        fieldName: "Seat hint",
        maxLen: 40,
        required: false
      });

      const session = await store.createSession({
        cafeId: cafe.cafe_id,
        tags,
        alias,
        seatHint,
        ttlMs: SESSION_TTL_MS
      });

      const token = signSessionToken(
        { sid: session.session_id, cid: cafe.cafe_id },
        config.sessionSecret
      );
      res.setHeader(
        "Set-Cookie",
        buildSessionCookie(token, {
          isProduction: config.isProduction,
          maxAgeSec: Math.floor(SESSION_TTL_MS / 1000)
        })
      );

      logEvent("INFO", "guest_checked_in", { cafe_id: cafe.cafe_id, tag_count: tags.length });
      const state = await matchService.buildViewerState(session, cafe);
      return res.status(201).json(state);
    } catch (err) {
      return next(err);
    }
  });

  app.get("/api/state", async (req, res, next) => {
    try {
      const ctx = await requireSession(req, res);
      if (!ctx) return;
      const state = await matchService.buildViewerState(ctx.session, ctx.cafe);
      res.json(state);
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/match/find", async (req, res, next) => {
    try {
      const ctx = await requireSession(req, res);
      if (!ctx) return;
      const match = await matchService.findOrCreateMatch(ctx.session, ctx.cafe);
      const state = await matchService.buildViewerState(ctx.session, ctx.cafe);
      res.json({ ...state, match });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/match/:matchId/respond", async (req, res, next) => {
    try {
      const ctx = await requireSession(req, res);
      if (!ctx) return;
      const matchId = sanitizeShortText(req.params.matchId, {
        fieldName: "Match ID",
        maxLen: 64,
        required: true
      });
      const decision = typeof req.body?.decision === "string" ? req.body.decision.trim().toLowerCase() : "";
      const outcome = await matchService.respond(ctx.session, ctx.cafe, matchId, decision);
      if (outcome.error) {
        return res.status(outcome.status).json({ error: outcome.error });
      }
      logEvent("INFO", "match_response_recorded", {
        cafe_id: ctx.cafe.cafe_id,
        decision,
        mutual_consent: outcome.match.mutual_consent
      });
      const state = await matchService.buildViewerState(ctx.session, ctx.cafe);
      return res.json(state);
    } catch (err) {
      return next(err);
    }
  });

  app.post("/api/session/extend", async (req, res, next) => {
    try {
      const ctx = await requireSession(req, res);
      if (!ctx) return;
      const updated = await store.extendSession(ctx.cafe.cafe_id, ctx.session.session_id, SESSION_EXTEND_MS);
      if (!updated) {
        return res.status(401).json({ error: "Session expired." });
      }
      const state = await matchService.buildViewerState(updated, ctx.cafe);
      return res.json(state);
    } catch (err) {
      return next(err);
    }
  });

  app.post("/api/session/leave", async (req, res, next) => {
    try {
      const cookies = parseCookies(req.headers.cookie);
      const parsed = verifySessionToken(cookies[COOKIE_NAME], config.sessionSecret);
      if (parsed) {
        await store.leaveSession(parsed.cid, parsed.sid);
        logEvent("INFO", "guest_left_cafe", { cafe_id: parsed.cid });
      }
      res.setHeader("Set-Cookie", clearSessionCookie({ isProduction: config.isProduction }));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    if (err instanceof ValidationError) {
      return res.status(400).json({ error: err.message });
    }
    logEvent("ERROR", "unhandled_request_error", { error_name: err?.name || "Error", error_message: err?.message || "", error_stack: err?.stack || "" });
    return res.status(500).json({ error: "Something went wrong. Please try again." });
  });

  return app;
}

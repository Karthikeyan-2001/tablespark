import { randomUUID } from "node:crypto";
import { loadDemoGuests, loadSampleCafes, SESSION_TTL_MS } from "../config.js";

export class MemoryStore {
  constructor({ seedDemo = false } = {}) {
    this.seedDemo = seedDemo;
    this.cafes = new Map();
    this.sessions = new Map(); // key: `${cafeId}:${sessionId}`
    this.matches = new Map(); // key: `${cafeId}:${matchId}`
  }

  async init() {
    for (const cafe of loadSampleCafes()) {
      this.cafes.set(cafe.cafe_id, { ...cafe });
    }
    if (this.seedDemo) {
      const now = Date.now();
      for (const guest of loadDemoGuests()) {
        this.sessions.set(`${guest.cafe_id}:${guest.session_id}`, {
          session_id: guest.session_id,
          cafe_id: guest.cafe_id,
          tags: [...guest.tags],
          alias: guest.alias,
          seat_hint: guest.seat_hint,
          status: "active",
          blocked_session_ids: [],
          gemini_calls: 0,
          auto_accept: Boolean(guest.auto_accept),
          created_at: now,
          expires_at: now + SESSION_TTL_MS
        });
      }
    }
  }

  async listCafes() {
    return Array.from(this.cafes.values())
      .filter((c) => c.active)
      .map(({ cafe_id, join_code, name, neighborhood }) => ({
        cafe_id,
        join_code,
        name,
        neighborhood
      }));
  }

  async getCafeByCode(code) {
    const upper = code.toUpperCase();
    for (const cafe of this.cafes.values()) {
      if (cafe.active && (cafe.join_code.toUpperCase() === upper || cafe.cafe_id.toUpperCase() === upper)) {
        return { ...cafe };
      }
    }
    return null;
  }

  async createSession({ cafeId, tags, alias, seatHint, ttlMs = SESSION_TTL_MS }) {
    const now = Date.now();
    const session = {
      session_id: randomUUID(),
      cafe_id: cafeId,
      tags: [...tags],
      alias,
      seat_hint: seatHint || "",
      status: "active",
      blocked_session_ids: [],
      gemini_calls: 0,
      auto_accept: false,
      created_at: now,
      expires_at: now + ttlMs
    };
    this.sessions.set(`${cafeId}:${session.session_id}`, session);
    return { ...session };
  }

  async getSession(cafeId, sessionId) {
    const item = this.sessions.get(`${cafeId}:${sessionId}`);
    if (!item || item.status === "left" || item.expires_at <= Date.now()) {
      return null;
    }
    return { ...item, blocked_session_ids: [...item.blocked_session_ids], tags: [...item.tags] };
  }

  async listActiveSessions(cafeId) {
    const now = Date.now();
    const out = [];
    for (const s of this.sessions.values()) {
      if (s.cafe_id === cafeId && s.status === "active" && s.expires_at > now) {
        out.push({ ...s, blocked_session_ids: [...s.blocked_session_ids], tags: [...s.tags] });
      }
    }
    return out;
  }

  async extendSession(cafeId, sessionId, extraMs) {
    const item = this.sessions.get(`${cafeId}:${sessionId}`);
    if (!item || item.status === "left" || item.expires_at <= Date.now()) {
      return null;
    }
    item.expires_at = Math.max(item.expires_at, Date.now()) + extraMs;
    return { ...item };
  }

  async leaveSession(cafeId, sessionId) {
    const item = this.sessions.get(`${cafeId}:${sessionId}`);
    if (item) {
      item.status = "left";
      item.alias = "";
      item.seat_hint = "";
      item.tags = [];
      item.expires_at = Date.now();
    }
    for (const m of this.matches.values()) {
      if (m.cafe_id === cafeId && (m.session_a === sessionId || m.session_b === sessionId)) {
        if (m.session_a === sessionId) m.consent_a = "declined";
        if (m.session_b === sessionId) m.consent_b = "declined";
      }
    }
  }

  async incrementGeminiCalls(cafeId, sessionId) {
    const item = this.sessions.get(`${cafeId}:${sessionId}`);
    if (!item) return 0;
    item.gemini_calls += 1;
    return item.gemini_calls;
  }

  async getActiveMatchForSession(cafeId, sessionId) {
    const now = Date.now();
    let latest = null;
    for (const m of this.matches.values()) {
      if (m.cafe_id !== cafeId || m.expires_at <= now) continue;
      if (m.session_a !== sessionId && m.session_b !== sessionId) continue;
      if (m.consent_a === "declined" || m.consent_b === "declined") continue;
      if (!latest || m.created_at > latest.created_at) {
        latest = m;
      }
    }
    return latest ? { ...latest, shared_tags: [...latest.shared_tags], follow_up_questions: [...latest.follow_up_questions] } : null;
  }

  async findCachedMatchForPair(cafeId, sessionA, sessionB) {
    const now = Date.now();
    for (const m of this.matches.values()) {
      if (m.cafe_id !== cafeId || m.expires_at <= now) continue;
      const samePair =
        (m.session_a === sessionA && m.session_b === sessionB) ||
        (m.session_a === sessionB && m.session_b === sessionA);
      if (samePair && m.consent_a !== "declined" && m.consent_b !== "declined") {
        return { ...m, shared_tags: [...m.shared_tags], follow_up_questions: [...m.follow_up_questions] };
      }
    }
    return null;
  }

  async createMatch({
    cafeId,
    sessionA,
    sessionB,
    sharedTags,
    cardTitle,
    cardPrompt,
    followUpQuestions,
    source,
    autoAcceptB = false,
    ttlMs = SESSION_TTL_MS
  }) {
    const now = Date.now();
    const match = {
      match_id: randomUUID(),
      cafe_id: cafeId,
      session_a: sessionA,
      session_b: sessionB,
      shared_tags: [...sharedTags],
      card_title: cardTitle,
      card_prompt: cardPrompt,
      follow_up_questions: [...followUpQuestions],
      source,
      consent_a: "pending",
      consent_b: autoAcceptB ? "accepted" : "pending",
      created_at: now,
      expires_at: now + ttlMs
    };
    this.matches.set(`${cafeId}:${match.match_id}`, match);
    return { ...match };
  }

  async respondToMatch({ cafeId, matchId, sessionId, decision }) {
    const match = this.matches.get(`${cafeId}:${matchId}`);
    if (!match || match.expires_at <= Date.now()) {
      return { error: "not_found" };
    }
    const isA = match.session_a === sessionId;
    const isB = match.session_b === sessionId;
    if (!isA && !isB) {
      return { error: "forbidden" };
    }
    const status = decision === "accept" ? "accepted" : "declined";
    if (isA) match.consent_a = status;
    if (isB) match.consent_b = status;

    if (status === "declined") {
      const partnerId = isA ? match.session_b : match.session_a;
      const mySession = this.sessions.get(`${cafeId}:${sessionId}`);
      if (mySession && !mySession.blocked_session_ids.includes(partnerId)) {
        mySession.blocked_session_ids.push(partnerId);
      }
      const partnerSession = this.sessions.get(`${cafeId}:${partnerId}`);
      if (partnerSession && !partnerSession.blocked_session_ids.includes(sessionId)) {
        partnerSession.blocked_session_ids.push(sessionId);
      }
    }

    return { match: { ...match, shared_tags: [...match.shared_tags], follow_up_questions: [...match.follow_up_questions] } };
  }
}

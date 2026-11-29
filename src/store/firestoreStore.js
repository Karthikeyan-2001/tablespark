import { randomUUID } from "node:crypto";
import { Firestore, FieldValue, Timestamp } from "@google-cloud/firestore";
import { loadSampleCafes, SESSION_TTL_MS } from "../config.js";

function toMillis(val) {
  if (!val) return 0;
  if (typeof val === "number") return val;
  if (typeof val.toMillis === "function") return val.toMillis();
  return 0;
}

function hydrateSession(id, data) {
  return {
    session_id: id,
    cafe_id: data.cafe_id,
    tags: Array.isArray(data.tags) ? data.tags : [],
    alias: data.alias || "",
    seat_hint: data.seat_hint || "",
    status: data.status || "active",
    blocked_session_ids: Array.isArray(data.blocked_session_ids) ? data.blocked_session_ids : [],
    gemini_calls: Number(data.gemini_calls || 0),
    auto_accept: false,
    created_at: toMillis(data.created_at),
    expires_at: toMillis(data.expires_at)
  };
}

function hydrateMatch(id, data) {
  return {
    match_id: id,
    cafe_id: data.cafe_id,
    session_a: data.session_a,
    session_b: data.session_b,
    shared_tags: Array.isArray(data.shared_tags) ? data.shared_tags : [],
    card_title: data.card_title || "",
    card_prompt: data.card_prompt || "",
    follow_up_questions: Array.isArray(data.follow_up_questions) ? data.follow_up_questions : [],
    source: data.source || "gemini",
    consent_a: data.consent_a || "pending",
    consent_b: data.consent_b || "pending",
    created_at: toMillis(data.created_at),
    expires_at: toMillis(data.expires_at)
  };
}

export class FirestoreStore {
  constructor({ projectId }) {
    this.db = new Firestore({ projectId });
  }

  async init() {
    const batch = this.db.batch();
    for (const cafe of loadSampleCafes()) {
      const ref = this.db.collection("cafes").doc(cafe.cafe_id);
      batch.set(ref, cafe, { merge: true });
    }
    await batch.commit();
  }

  async listCafes() {
    const snap = await this.db.collection("cafes").where("active", "==", true).get();
    return snap.docs.map((doc) => {
      const d = doc.data();
      return {
        cafe_id: d.cafe_id || doc.id,
        join_code: d.join_code,
        name: d.name,
        neighborhood: d.neighborhood
      };
    });
  }

  async getCafeByCode(code) {
    const upper = code.toUpperCase();
    const byJoin = await this.db
      .collection("cafes")
      .where("join_code", "==", upper)
      .where("active", "==", true)
      .limit(1)
      .get();
    if (!byJoin.empty) {
      return byJoin.docs[0].data();
    }
    const byId = await this.db.collection("cafes").doc(code.toLowerCase()).get();
    if (byId.exists && byId.data().active) {
      return byId.data();
    }
    return null;
  }

  async createSession({ cafeId, tags, alias, seatHint, ttlMs = SESSION_TTL_MS }) {
    const sessionId = randomUUID();
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const docData = {
      cafe_id: cafeId,
      tags: [...tags],
      alias,
      seat_hint: seatHint || "",
      status: "active",
      blocked_session_ids: [],
      gemini_calls: 0,
      created_at: Timestamp.fromMillis(now),
      expires_at: Timestamp.fromMillis(expiresAt)
    };
    await this.db.collection("cafes").doc(cafeId).collection("sessions").doc(sessionId).set(docData);
    return hydrateSession(sessionId, docData);
  }

  async getSession(cafeId, sessionId) {
    const doc = await this.db.collection("cafes").doc(cafeId).collection("sessions").doc(sessionId).get();
    if (!doc.exists) return null;
    const session = hydrateSession(doc.id, doc.data());
    if (session.status === "left" || session.expires_at <= Date.now()) {
      return null;
    }
    return session;
  }

  async listActiveSessions(cafeId) {
    const nowMs = Date.now();
    const snap = await this.db
      .collection("cafes")
      .doc(cafeId)
      .collection("sessions")
      .where("status", "==", "active")
      .limit(50)
      .get();
    return snap.docs
      .map((d) => hydrateSession(d.id, d.data()))
      .filter((s) => s.expires_at > nowMs);
  }

  async extendSession(cafeId, sessionId, extraMs) {
    const ref = this.db.collection("cafes").doc(cafeId).collection("sessions").doc(sessionId);
    const updated = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const current = hydrateSession(snap.id, snap.data());
      if (current.status === "left" || current.expires_at <= Date.now()) return null;
      const newExpiry = Math.max(current.expires_at, Date.now()) + extraMs;
      tx.update(ref, { expires_at: Timestamp.fromMillis(newExpiry) });
      return { ...current, expires_at: newExpiry };
    });
    return updated;
  }

  async leaveSession(cafeId, sessionId) {
    const cafeRef = this.db.collection("cafes").doc(cafeId);
    const sessionRef = cafeRef.collection("sessions").doc(sessionId);
    await sessionRef.set(
      {
        status: "left",
        alias: "",
        seat_hint: "",
        tags: [],
        expires_at: Timestamp.now()
      },
      { merge: true }
    );

    const [asA, asB] = await Promise.all([
      cafeRef.collection("matches").where("session_a", "==", sessionId).get(),
      cafeRef.collection("matches").where("session_b", "==", sessionId).get()
    ]);

    const batch = this.db.batch();
    for (const d of asA.docs) batch.update(d.ref, { consent_a: "declined" });
    for (const d of asB.docs) batch.update(d.ref, { consent_b: "declined" });
    await batch.commit();
  }

  async incrementGeminiCalls(cafeId, sessionId) {
    const ref = this.db.collection("cafes").doc(cafeId).collection("sessions").doc(sessionId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return 0;
      const next = Number(snap.data().gemini_calls || 0) + 1;
      tx.update(ref, { gemini_calls: next });
      return next;
    });
  }

  async getActiveMatchForSession(cafeId, sessionId) {
    const nowMs = Date.now();
    const matchesRef = this.db.collection("cafes").doc(cafeId).collection("matches");
    const [asA, asB] = await Promise.all([
      matchesRef.where("session_a", "==", sessionId).get(),
      matchesRef.where("session_b", "==", sessionId).get()
    ]);
    const candidates = [...asA.docs, ...asB.docs]
      .map((d) => hydrateMatch(d.id, d.data()))
      .filter((m) => m.expires_at > nowMs && m.consent_a !== "declined" && m.consent_b !== "declined")
      .sort((a, b) => b.created_at - a.created_at);
    return candidates[0] || null;
  }

  async findCachedMatchForPair(cafeId, sessionA, sessionB) {
    const nowMs = Date.now();
    const matchesRef = this.db.collection("cafes").doc(cafeId).collection("matches");
    const [asA, asB] = await Promise.all([
      matchesRef.where("session_a", "==", sessionA).get(),
      matchesRef.where("session_a", "==", sessionB).get()
    ]);
    const candidates = [...asA.docs, ...asB.docs]
      .map((d) => hydrateMatch(d.id, d.data()))
      .filter(
        (m) =>
          ((m.session_a === sessionA && m.session_b === sessionB) ||
            (m.session_a === sessionB && m.session_b === sessionA)) &&
          m.expires_at > nowMs &&
          m.consent_a !== "declined" &&
          m.consent_b !== "declined"
      );
    return candidates[0] || null;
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
    ttlMs = SESSION_TTL_MS
  }) {
    const matchId = randomUUID();
    const now = Date.now();
    const expiresAt = now + ttlMs;
    const docData = {
      cafe_id: cafeId,
      session_a: sessionA,
      session_b: sessionB,
      shared_tags: [...sharedTags],
      card_title: cardTitle,
      card_prompt: cardPrompt,
      follow_up_questions: [...followUpQuestions],
      source,
      consent_a: "pending",
      consent_b: "pending",
      created_at: Timestamp.fromMillis(now),
      expires_at: Timestamp.fromMillis(expiresAt)
    };
    await this.db.collection("cafes").doc(cafeId).collection("matches").doc(matchId).set(docData);
    return hydrateMatch(matchId, docData);
  }

  async respondToMatch({ cafeId, matchId, sessionId, decision }) {
    const cafeRef = this.db.collection("cafes").doc(cafeId);
    const matchRef = cafeRef.collection("matches").doc(matchId);

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(matchRef);
      if (!snap.exists) return { error: "not_found" };
      const match = hydrateMatch(snap.id, snap.data());
      if (match.expires_at <= Date.now()) return { error: "not_found" };

      const isA = match.session_a === sessionId;
      const isB = match.session_b === sessionId;
      if (!isA && !isB) return { error: "forbidden" };

      const status = decision === "accept" ? "accepted" : "declined";
      const updateField = isA ? { consent_a: status } : { consent_b: status };
      tx.update(matchRef, updateField);

      if (status === "declined") {
        const partnerId = isA ? match.session_b : match.session_a;
        tx.update(cafeRef.collection("sessions").doc(sessionId), {
          blocked_session_ids: FieldValue.arrayUnion(partnerId)
        });
        tx.update(cafeRef.collection("sessions").doc(partnerId), {
          blocked_session_ids: FieldValue.arrayUnion(sessionId)
        });
      }

      if (isA) match.consent_a = status;
      if (isB) match.consent_b = status;
      return { match };
    });
  }
}

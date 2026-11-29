import { MAX_GEMINI_CALLS_PER_SESSION } from "../config.js";
import { ValidationError } from "../security.js";

export function computeSharedTags(tagsA, tagsB) {
  const setB = new Set(tagsB);
  return tagsA.filter((t) => setB.has(t));
}

export function pickBestPeer(viewerSession, activeSessions) {
  const blocked = new Set(viewerSession.blocked_session_ids || []);
  const candidates = activeSessions.filter(
    (s) =>
      s.session_id !== viewerSession.session_id &&
      !blocked.has(s.session_id) &&
      !(s.blocked_session_ids || []).includes(viewerSession.session_id)
  );

  if (candidates.length === 0) return null;

  const scored = candidates.map((peer) => {
    const shared = computeSharedTags(viewerSession.tags, peer.tags);
    return { peer, shared, score: shared.length };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.peer.created_at - a.peer.created_at;
  });

  return scored[0];
}

export function sanitizeMatchForViewer(match, viewerSessionId, partnerSession) {
  const isA = match.session_a === viewerSessionId;
  const myConsent = isA ? match.consent_a : match.consent_b;
  const partnerConsent = isA ? match.consent_b : match.consent_a;
  const mutualConsent = match.consent_a === "accepted" && match.consent_b === "accepted";

  return {
    match_id: match.match_id,
    shared_tags: match.shared_tags,
    card_title: match.card_title,
    card_prompt: match.card_prompt,
    follow_up_questions: match.follow_up_questions,
    source: match.source,
    my_consent: myConsent,
    partner_consent: partnerConsent,
    mutual_consent: mutualConsent,
    // Strictly omit partner alias and seat_hint unless BOTH sides explicitly consented
    partner:
      mutualConsent && partnerSession
        ? {
            alias: partnerSession.alias,
            seat_hint: partnerSession.seat_hint || "No seat hint provided"
          }
        : null
  };
}

export class MatchService {
  constructor({ store, gemini }) {
    this.store = store;
    this.gemini = gemini;
  }

  async buildViewerState(session, cafe) {
    const activeSessions = await this.store.listActiveSessions(cafe.cafe_id);
    const activeMatch = await this.store.getActiveMatchForSession(cafe.cafe_id, session.session_id);

    let matchView = null;
    if (activeMatch) {
      const partnerId =
        activeMatch.session_a === session.session_id ? activeMatch.session_b : activeMatch.session_a;
      const partnerSession =
        activeMatch.consent_a === "accepted" && activeMatch.consent_b === "accepted"
          ? await this.store.getSession(cafe.cafe_id, partnerId)
          : null;
      matchView = sanitizeMatchForViewer(activeMatch, session.session_id, partnerSession);
    }

    return {
      cafe: {
        cafe_id: cafe.cafe_id,
        join_code: cafe.join_code,
        name: cafe.name,
        neighborhood: cafe.neighborhood
      },
      session: {
        tags: session.tags,
        expires_at: session.expires_at,
        gemini_calls_remaining: Math.max(0, MAX_GEMINI_CALLS_PER_SESSION - session.gemini_calls)
      },
      nearby_count: Math.max(0, activeSessions.length - 1),
      match: matchView,
      solo_spark: matchView ? null : this.gemini.generateSoloSpark({ tags: session.tags, cafeName: cafe.name })
    };
  }

  async findOrCreateMatch(session, cafe) {
    const existing = await this.store.getActiveMatchForSession(cafe.cafe_id, session.session_id);
    if (existing) {
      const partnerId = existing.session_a === session.session_id ? existing.session_b : existing.session_a;
      const partnerSession =
        existing.consent_a === "accepted" && existing.consent_b === "accepted"
          ? await this.store.getSession(cafe.cafe_id, partnerId)
          : null;
      return sanitizeMatchForViewer(existing, session.session_id, partnerSession);
    }

    const activeSessions = await this.store.listActiveSessions(cafe.cafe_id);
    const best = pickBestPeer(session, activeSessions);
    if (!best) {
      return null;
    }

    const cached = await this.store.findCachedMatchForPair(
      cafe.cafe_id,
      session.session_id,
      best.peer.session_id
    );
    if (cached) {
      return sanitizeMatchForViewer(cached, session.session_id, null);
    }

    let card;
    if (session.gemini_calls >= MAX_GEMINI_CALLS_PER_SESSION) {
      card = await this.gemini.generateConversationCard({
        sharedTags: best.shared,
        tagsA: session.tags,
        tagsB: best.peer.tags,
        cafeName: cafe.name
      });
    } else {
      await this.store.incrementGeminiCalls(cafe.cafe_id, session.session_id);
      card = await this.gemini.generateConversationCard({
        sharedTags: best.shared,
        tagsA: session.tags,
        tagsB: best.peer.tags,
        cafeName: cafe.name
      });
    }

    const created = await this.store.createMatch({
      cafeId: cafe.cafe_id,
      sessionA: session.session_id,
      sessionB: best.peer.session_id,
      sharedTags: best.shared,
      cardTitle: card.card_title,
      cardPrompt: card.card_prompt,
      followUpQuestions: card.follow_up_questions,
      source: card.source,
      autoAcceptB: Boolean(best.peer.auto_accept)
    });

    return sanitizeMatchForViewer(created, session.session_id, null);
  }

  async respond(session, cafe, matchId, decision) {
    if (decision !== "accept" && decision !== "decline") {
      throw new ValidationError("Decision must be 'accept' or 'decline'.");
    }
    const result = await this.store.respondToMatch({
      cafeId: cafe.cafe_id,
      matchId,
      sessionId: session.session_id,
      decision
    });
    if (result.error === "not_found") {
      return { status: 404, error: "Match not found or expired." };
    }
    if (result.error === "forbidden") {
      return { status: 403, error: "You do not belong to this match." };
    }
    const match = result.match;
    const partnerId = match.session_a === session.session_id ? match.session_b : match.session_a;
    const partnerSession =
      match.consent_a === "accepted" && match.consent_b === "accepted"
        ? await this.store.getSession(cafe.cafe_id, partnerId)
        : null;
    return { status: 200, match: sanitizeMatchForViewer(match, session.session_id, partnerSession) };
  }
}

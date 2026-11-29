const state = {
  tags: [],
  tagMap: new Map(),
  selectedTags: new Set(),
  cafes: [],
  currentMatchId: null,
  pollTimer: null
};

const els = {
  alertBox: document.getElementById("alert-box"),
  checkinView: document.getElementById("checkin-view"),
  loungeView: document.getElementById("lounge-view"),
  checkinForm: document.getElementById("checkin-form"),
  cafeCode: document.getElementById("cafe-code"),
  cafePills: document.getElementById("cafe-pills"),
  tagGrid: document.getElementById("tag-grid"),
  tagCounter: document.getElementById("tag-counter"),
  aliasInput: document.getElementById("alias-input"),
  seatInput: document.getElementById("seat-input"),
  checkinBtn: document.getElementById("checkin-btn"),
  loungeCafeName: document.getElementById("lounge-cafe-name"),
  loungeMeta: document.getElementById("lounge-meta"),
  myTagsBar: document.getElementById("my-tags-bar"),
  extendBtn: document.getElementById("extend-btn"),
  leaveBtn: document.getElementById("leave-btn"),
  matchCard: document.getElementById("match-card"),
  matchTitle: document.getElementById("match-title"),
  matchSharedTags: document.getElementById("match-shared-tags"),
  matchPrompt: document.getElementById("match-prompt"),
  matchQuestions: document.getElementById("match-questions"),
  consentControls: document.getElementById("consent-controls"),
  acceptBtn: document.getElementById("accept-btn"),
  declineBtn: document.getElementById("decline-btn"),
  waitingBanner: document.getElementById("waiting-banner"),
  revealBanner: document.getElementById("reveal-banner"),
  partnerAlias: document.getElementById("partner-alias"),
  partnerSeat: document.getElementById("partner-seat"),
  soloCard: document.getElementById("solo-card"),
  soloTitle: document.getElementById("solo-title"),
  soloPrompt: document.getElementById("solo-prompt"),
  soloQuestions: document.getElementById("solo-questions"),
  findMatchBtn: document.getElementById("find-match-btn"),
  refreshBtn: document.getElementById("refresh-btn")
};

function showAlert(msg) {
  if (!msg) {
    els.alertBox.classList.add("hidden");
    els.alertBox.textContent = "";
    return;
  }
  els.alertBox.textContent = msg;
  els.alertBox.classList.remove("hidden");
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Request failed");
    err.status = res.status;
    throw err;
  }
  return data;
}

function updateCheckinValidity() {
  const ready =
    state.selectedTags.size === 3 &&
    els.cafeCode.value.trim().length >= 3 &&
    els.aliasInput.value.trim().length >= 1;
  els.checkinBtn.disabled = !ready;
  els.tagCounter.textContent = `${state.selectedTags.size} / 3`;
}

function renderTagPicker() {
  els.tagGrid.innerHTML = "";
  for (const tag of state.tags) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-chip";
    if (state.selectedTags.has(tag.id)) {
      btn.classList.add("selected");
    }
    btn.textContent = tag.label;
    btn.addEventListener("click", () => {
      if (state.selectedTags.has(tag.id)) {
        state.selectedTags.delete(tag.id);
      } else if (state.selectedTags.size < 3) {
        state.selectedTags.add(tag.id);
      }
      renderTagPicker();
      updateCheckinValidity();
    });
    els.tagGrid.appendChild(btn);
  }
}

function renderCafePills() {
  els.cafePills.innerHTML = "";
  for (const cafe of state.cafes) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cafe-pill";
    btn.textContent = `${cafe.join_code} · ${cafe.name}`;
    btn.addEventListener("click", () => {
      els.cafeCode.value = cafe.join_code;
      updateCheckinValidity();
    });
    els.cafePills.appendChild(btn);
  }
}

function renderQuestions(ulEl, questions) {
  ulEl.innerHTML = "";
  for (const q of questions || []) {
    const li = document.createElement("li");
    li.textContent = q;
    ulEl.appendChild(li);
  }
}

function formatMinutesLeft(expiresAt) {
  const mins = Math.max(1, Math.round((expiresAt - Date.now()) / 60000));
  return `${mins} min left`;
}

function renderLounge(data) {
  els.checkinView.classList.add("hidden");
  els.loungeView.classList.remove("hidden");

  els.loungeCafeName.textContent = `${data.cafe.name} (${data.cafe.join_code})`;
  const nearbyText =
    data.nearby_count === 0
      ? "No other active guests yet"
      : `${data.nearby_count} other opt-in guest${data.nearby_count === 1 ? "" : "s"} here`;
  els.loungeMeta.textContent = `${nearbyText} · ${formatMinutesLeft(data.session.expires_at)}`;

  els.myTagsBar.innerHTML = "";
  for (const tagId of data.session.tags) {
    const span = document.createElement("span");
    span.className = "mini-tag";
    span.textContent = `#${state.tagMap.get(tagId) || tagId}`;
    els.myTagsBar.appendChild(span);
  }

  if (data.match) {
    state.currentMatchId = data.match.match_id;
    els.soloCard.classList.add("hidden");
    els.matchCard.classList.remove("hidden");

    els.matchTitle.textContent = data.match.card_title;
    els.matchPrompt.textContent = data.match.card_prompt;

    els.matchSharedTags.innerHTML = "";
    const sharedList = data.match.shared_tags.length > 0 ? data.match.shared_tags : ["complementary-vibe"];
    for (const id of sharedList) {
      const span = document.createElement("span");
      span.className = "mini-tag";
      span.textContent =
        id === "complementary-vibe" ? "Complementary interests" : `Shared: ${state.tagMap.get(id) || id}`;
      els.matchSharedTags.appendChild(span);
    }

    renderQuestions(els.matchQuestions, data.match.follow_up_questions);

    if (data.match.mutual_consent && data.match.partner) {
      els.consentControls.classList.add("hidden");
      els.waitingBanner.classList.add("hidden");
      els.revealBanner.classList.remove("hidden");
      els.partnerAlias.textContent = data.match.partner.alias;
      els.partnerSeat.textContent = data.match.partner.seat_hint;
    } else if (data.match.my_consent === "accepted") {
      els.consentControls.classList.add("hidden");
      els.revealBanner.classList.add("hidden");
      els.waitingBanner.classList.remove("hidden");
    } else {
      els.consentControls.classList.remove("hidden");
      els.waitingBanner.classList.add("hidden");
      els.revealBanner.classList.add("hidden");
    }
  } else {
    state.currentMatchId = null;
    els.matchCard.classList.add("hidden");
    els.soloCard.classList.remove("hidden");
    els.soloTitle.textContent = data.solo_spark?.card_title || "Café Lounge";
    els.soloPrompt.textContent = data.solo_spark?.card_prompt || "";
    renderQuestions(els.soloQuestions, data.solo_spark?.follow_up_questions || []);
  }
}

function showCheckin() {
  stopPolling();
  els.loungeView.classList.add("hidden");
  els.checkinView.classList.remove("hidden");
}

function startPolling() {
  stopPolling();
  state.pollTimer = setInterval(async () => {
    try {
      const data = await api("/api/state");
      renderLounge(data);
    } catch (err) {
      if (err.status === 401) {
        showCheckin();
      }
    }
  }, 10000);
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

els.cafeCode.addEventListener("input", updateCheckinValidity);
els.aliasInput.addEventListener("input", updateCheckinValidity);

els.checkinForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAlert("");
  els.checkinBtn.disabled = true;
  try {
    const data = await api("/api/checkin", {
      method: "POST",
      body: JSON.stringify({
        cafe_code: els.cafeCode.value,
        tags: Array.from(state.selectedTags),
        alias: els.aliasInput.value,
        seat_hint: els.seatInput.value
      })
    });
    renderLounge(data);
    startPolling();
  } catch (err) {
    showAlert(err.message);
    updateCheckinValidity();
  }
});

els.findMatchBtn.addEventListener("click", async () => {
  showAlert("");
  els.findMatchBtn.disabled = true;
  try {
    const data = await api("/api/match/find", { method: "POST" });
    renderLounge(data);
    if (!data.match) {
      showAlert("No compatible active guests right now—try Refresh in a minute.");
    }
  } catch (err) {
    showAlert(err.message);
  } finally {
    els.findMatchBtn.disabled = false;
  }
});

els.refreshBtn.addEventListener("click", async () => {
  showAlert("");
  try {
    const data = await api("/api/state");
    renderLounge(data);
  } catch (err) {
    if (err.status === 401) showCheckin();
    else showAlert(err.message);
  }
});

async function respond(decision) {
  if (!state.currentMatchId) return;
  showAlert("");
  try {
    const data = await api(`/api/match/${encodeURIComponent(state.currentMatchId)}/respond`, {
      method: "POST",
      body: JSON.stringify({ decision })
    });
    renderLounge(data);
  } catch (err) {
    showAlert(err.message);
  }
}

els.acceptBtn.addEventListener("click", () => respond("accept"));
els.declineBtn.addEventListener("click", () => respond("decline"));

els.extendBtn.addEventListener("click", async () => {
  showAlert("");
  try {
    const data = await api("/api/session/extend", { method: "POST" });
    renderLounge(data);
  } catch (err) {
    showAlert(err.message);
  }
});

els.leaveBtn.addEventListener("click", async () => {
  showAlert("");
  try {
    await api("/api/session/leave", { method: "POST" });
  } finally {
    showCheckin();
  }
});

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const prefill = params.get("cafe");
  if (prefill) {
    els.cafeCode.value = prefill.toUpperCase();
  }

  const [tagsRes, cafesRes] = await Promise.all([api("/api/tags"), api("/api/cafes")]);
  state.tags = tagsRes.tags;
  state.tagMap = new Map(tagsRes.tags.map((t) => [t.id, t.label]));
  state.cafes = cafesRes.cafes;

  renderTagPicker();
  renderCafePills();
  updateCheckinValidity();

  try {
    const existing = await api("/api/state");
    renderLounge(existing);
    startPolling();
  } catch {
    showCheckin();
  }
}

boot().catch((err) => showAlert(err.message));

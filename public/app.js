// quiz-wiki frontend — single-page wizard: input → refine/approve → quiz → results.
const app = document.getElementById("view");

const state = {
  refined: null, // { topic, description, wikipediaTitle }
  quiz: null, // { topic, questions }
  index: 0,
  answers: [], // { chosen, correct }
  modelOk: false,
};

const COUNTS = [3, 5, 10, 15, 20];

// ---------- API helpers ----------
async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- Render shell ----------
function setCard(html) {
  app.innerHTML = `<section class="card">${html}</section>`;
}

// ---------- Screen: input ----------
function renderInput() {
  setCard(`
    <h2>What do you want to learn about?</h2>
    <p class="lead">Type any subject — rough spelling is fine. Gemma4 will refine it into a clean Wikipedia topic for you to approve, then build a quiz from the article.</p>
    <div class="row">
      <div class="field">
        <input id="subject" type="text" placeholder="e.g. revoltion french, black hoels, quantum mech" autofocus />
      </div>
    </div>
    <div class="btn-row" style="margin-top:20px">
      <button class="btn btn-primary" id="go">Refine topic →</button>
    </div>
    <p class="hint">Try: <span class="example" data-q="revoltion french">revoltion french</span> · <span class="example" data-q="black hoels">black hoels</span> · <span class="example" data-q="roman empire">roman empire</span></p>
  `);

  const input = document.getElementById("subject");
  const go = () => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    renderRefining(v);
  };
  document.getElementById("go").onclick = go;
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  document.querySelectorAll(".example").forEach((el) => {
    el.onclick = () => { input.value = el.dataset.q; input.focus(); };
  });
}

// ---------- Screen: refining (loading) ----------
async function renderRefining(subject) {
  setCard(`
    <div class="loading">
      <div class="spinner"></div>
      <p>Refining “<b>${escapeHtml(subject)}</b>” with Gemma4…</p>
      <p class="sub">Searching Wikipedia and picking the best match.</p>
    </div>
  `);
  try {
    const r = await api("/api/refine", { subject });
    if (!r.wikipediaTitle) {
      renderNoResult(subject);
      return;
    }
    state.refined = r;
    renderApprove(false);
  } catch (e) {
    renderError(e.message, "Couldn't refine the topic.");
  }
}

function renderNoResult(subject) {
  setCard(`
    <h2>No Wikipedia match found</h2>
    <p class="lead">Gemma4 couldn't find a Wikipedia article for “<b>${escapeHtml(subject)}</b>”. Try a different wording.</p>
    <div class="btn-row"><button class="btn btn-primary" id="back">← Try again</button></div>
  `);
  document.getElementById("back").onclick = renderInput;
}

// ---------- Screen: approve / edit ----------
function renderApprove(editing) {
  const r = state.refined;
  setCard(`
    <div class="refine-card">
      <div>
        <div class="label-tag">Refined topic</div>
        <h3 class="refined-topic">${escapeHtml(r.topic)}</h3>
        <p class="refined-desc">${escapeHtml(r.description || "")}</p>
      </div>

      <div class="row">
        <div class="field count-field">
          <label for="count">Number of questions</label>
          <select id="count">
            ${COUNTS.map((c) => `<option value="${c}">${c} questions</option>`).join("")}
          </select>
        </div>
      </div>

      <div class="edit-wrap ${editing ? "show" : ""}" id="edit-wrap">
        <label for="edit-topic">Edit topic (Wikipedia title)</label>
        <input id="edit-topic" type="text" value="${escapeAttr(r.wikipediaTitle || r.topic)}" />
        <p class="hint">Use the exact Wikipedia article title for best results.</p>
      </div>

      <div class="btn-row">
        <button class="btn btn-primary" id="generate">Generate quiz →</button>
        <button class="btn btn-ghost" id="edit-btn">${editing ? "Cancel" : "✎ Edit topic"}</button>
        <button class="btn btn-ghost" id="back">← New subject</button>
      </div>
    </div>
  `);

  document.getElementById("generate").onclick = async () => {
    let title = r.wikipediaTitle;
    const editWrap = document.getElementById("edit-wrap");
    if (editWrap.classList.contains("show")) {
      title = document.getElementById("edit-topic").value.trim() || r.wikipediaTitle;
    }
    const count = parseInt(document.getElementById("count").value, 10);
    state.refined.wikipediaTitle = title;
    renderGenerating(title, count);
  };
  document.getElementById("edit-btn").onclick = () => renderApprove(!editing);
  document.getElementById("back").onclick = renderInput;
}

// ---------- Screen: generating quiz ----------
async function renderGenerating(title, count) {
  setCard(`
    <div class="loading">
      <div class="spinner"></div>
      <p>Reading Wikipedia & writing ${count} questions…</p>
      <p class="sub">Gemma4 is working from the article for “<b>${escapeHtml(title)}</b>”. This can take 10–30s.</p>
    </div>
  `);
  try {
    const q = await api("/api/quiz", { wikipediaTitle: title, count });
    state.quiz = q;
    state.index = 0;
    state.answers = [];
    renderQuestion();
  } catch (e) {
    renderError(e.message, "Couldn't generate the quiz.");
  }
}

// ---------- Screen: question ----------
function renderQuestion() {
  const { questions } = state.quiz;
  const i = state.index;
  const q = questions[i];
  const answered = state.answers[i] != null;
  const chosen = answered ? state.answers[i].chosen : -1;

  setCard(`
    <div class="progress">
      <div class="progress-bar"><span style="width:${((i) / questions.length) * 100}%"></span></div>
      <div class="progress-count">${i + 1} / ${questions.length}</div>
    </div>
    <div class="q-num">Question ${i + 1} of ${questions.length}</div>
    <div class="q-text">${escapeHtml(q.question)}</div>
    <div class="options" id="options">
      ${q.options
        .map(
          (opt, idx) => `
        <button class="option ${answered ? optionClass(idx, chosen, q.answerIndex) : ""}" data-idx="${idx}" ${answered ? "disabled" : ""}>
          <span class="key">${String.fromCharCode(65 + idx)}</span>
          <span class="opt-text">${escapeHtml(opt)}</span>
        </button>`
        )
        .join("")}
    </div>
    ${answered ? feedbackHtml(q, chosen) : ""}
  `);

  document.querySelectorAll(".option").forEach((btn) => {
    btn.onclick = () => {
      const idx = parseInt(btn.dataset.idx, 10);
      state.answers[i] = { chosen: idx, correct: idx === q.answerIndex };
      renderQuestion();
      // Auto-advance after a short pause if there are more questions.
    };
  });

  if (answered) {
    const nextBtn = document.getElementById("next");
    if (nextBtn) nextBtn.onclick = () => (i + 1 < questions.length ? (state.index++, renderQuestion()) : renderResults());
  }
}

function optionClass(idx, chosen, correct) {
  if (idx === correct) return "correct";
  if (idx === chosen) return "wrong";
  return "";
}

function feedbackHtml(q, chosen) {
  const ok = chosen === q.answerIndex;
  const nextLabel = state.index + 1 < state.quiz.questions.length ? "Next question →" : "See results →";
  return `
    <div class="feedback">
      <div class="verdict ${ok ? "good" : "bad"}">${ok ? "✓ Correct" : "✗ Not quite"}</div>
      <div class="expl">${q.explanation ? escapeHtml(q.explanation) : ""}</div>
    </div>
    <div class="btn-row" style="margin-top:16px">
      <button class="btn btn-primary" id="next">${nextLabel}</button>
    </div>
  `;
}

// ---------- Screen: results ----------
function renderResults() {
  const { questions } = state.quiz;
  const score = state.answers.filter((a) => a.correct).length;
  const pct = Math.round((score / questions.length) * 100);
  const r = 52, c = 2 * Math.PI * r;
  const dash = (pct / 100) * c;
  const msg =
    pct >= 80 ? "Excellent!" : pct >= 60 ? "Nice work." : pct >= 40 ? "Keep going." : "Good try — revisit the article and retry.";

  setCard(`
    <div class="results-head">
      <h2>Quiz complete</h2>
      <p class="lead">${escapeHtml(msg)} — ${escapeHtml(state.quiz.topic)}</p>
      <div class="score-ring">
        <svg width="130" height="130" viewBox="0 0 130 130">
          <circle cx="65" cy="65" r="${r}" fill="none" stroke="var(--border)" stroke-width="12"/>
          <circle cx="65" cy="65" r="${r}" fill="none" stroke="url(#g)" stroke-width="12" stroke-linecap="round"
            stroke-dasharray="${dash} ${c}" stroke-dashoffset="0"/>
          <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#5b8cff"/><stop offset="1" stop-color="#8b5bff"/>
          </linearGradient></defs>
        </svg>
        <div class="num">${score}/${questions.length}</div>
      </div>
      <p class="score-label">${pct}% correct</p>
    </div>
    <div class="btn-row" style="justify-content:center">
      <button class="btn btn-primary" id="again">↻ New subject</button>
      <button class="btn btn-ghost" id="retry">↻ Retry same topic</button>
    </div>
  `);

  document.getElementById("again").onclick = () => { reset(); renderInput(); };
  document.getElementById("retry").onclick = () => {
    const title = state.refined.wikipediaTitle;
    const count = state.quiz.questions.length;
    reset();
    state.refined = { wikipediaTitle: title, topic: title };
    renderGenerating(title, count);
  };
}

// ---------- Error ----------
function renderError(detail, title) {
  setCard(`
    <div class="card error-box">
      <h2>${escapeHtml(title || "Something went wrong")}</h2>
      <p class="lead">${escapeHtml(detail || "")}</p>
      <div class="btn-row">
        <button class="btn btn-primary" id="back">← Back to start</button>
      </div>
    </div>
  `);
  document.getElementById("back").onclick = () => { reset(); renderInput(); };
}

// ---------- utils ----------
function reset() {
  state.refined = null;
  state.quiz = null;
  state.index = 0;
  state.answers = [];
}
function escapeHtml(s) {
  return (s ?? "").toString().replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

// ---------- boot ----------
async function boot() {
  renderInput();
  try {
    const h = await api("/api/health");
    const status = document.getElementById("status");
    if (h.ok && h.modelAvailable) {
      state.modelOk = true;
      status.dataset.state = "ok";
      status.querySelector(".status-text").textContent = `${h.model} ready`;
    } else if (h.ok && !h.modelAvailable) {
      status.dataset.state = "err";
      status.querySelector(".status-text").textContent = `model ${h.model} missing`;
    } else {
      status.dataset.state = "err";
      status.querySelector(".status-text").textContent = "ollama offline";
    }
  } catch {
    const status = document.getElementById("status");
    status.dataset.state = "err";
    status.querySelector(".status-text").textContent = "ollama offline";
  }
}

boot();
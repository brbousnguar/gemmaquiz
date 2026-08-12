// quiz-wiki — Wikipedia quiz generator backed by a local Gemma4 model via Ollama.
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT || 3000;
const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434";
// gemma4:e2b is ~2x faster than gemma4:latest on this machine's Intel Arc GPU
// (28 tok/s vs 16 tok/s) with plenty of quality for quiz generation.
// Override with OLLAMA_MODEL="gemma4:latest" for maximum quality.
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "gemma4:e2b";
const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || "30m"; // keep model warm between calls
// gemma4 is a thinking model — it emits reasoning tokens that consume the
// generation budget and add latency. We disable thinking by default for speed
// (the tasks here don't benefit from chain-of-thought). Set OLLAMA_THINK=1 to enable.
const THINK = process.env.OLLAMA_THINK === "1" || process.env.OLLAMA_THINK === "true";
const WIKI_API = "https://en.wikipedia.org/w/api.php";
const WIKI_REST = "https://en.wikipedia.org/api/rest_v1";

const app = express();
app.use(express.json({ limit: "1mb" }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Call Ollama chat with a JSON-constrained response. Retries once on parse failure. */
async function ollamaJSON(messages, { temperature = 0.4, numPredict, maxRetries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages,
        stream: false,
        format: "json",
        think: THINK,
        keep_alive: KEEP_ALIVE,
        options: { temperature, ...(numPredict ? { num_predict: numPredict } : {}) },
      }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Ollama HTTP ${res.status}: ${txt.slice(0, 300)}`);
    }
    const data = await res.json();
    const content = data?.message?.content ?? "";
    if (!content) throw new Error("Ollama returned an empty response.");
    try {
      return JSON.parse(content);
    } catch (e) {
      lastErr = `JSON parse failed: ${e.message}; raw: ${content.slice(0, 200)}`;
      // retry — ask the model to return strict JSON
      messages = [
        ...messages,
        { role: "assistant", content },
        {
          role: "user",
          content:
            "Your previous reply was not valid JSON. Reply ONLY with a single valid JSON object, no prose, no markdown fences.",
        },
      ];
    }
  }
  throw new Error(lastErr || "Ollama JSON failed after retries.");
}

/** Search Wikipedia for a query, return top hits with title + snippet. */
async function wikiSearch(query, limit = 8) {
  const url = `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=${limit}&format=json`;
  const res = await fetch(url, { headers: { "User-Agent": "quiz-wiki/1.0 (local)" } });
  if (!res.ok) throw new Error(`Wikipedia search HTTP ${res.status}`);
  const data = await res.json();
  const hits = (data?.query?.search ?? []).map((h) => ({
    title: h.title,
    snippet: stripHtml(h.snippet),
  }));
  return hits;
}

/** Fetch the plain-text extract of a Wikipedia page (follows redirects). */
async function wikiExtract(title) {
  const url = `${WIKI_API}?action=query&prop=extracts&explaintext=1&exsectionformat=plain&redirects=1&titles=${encodeURIComponent(
    title
  )}&format=json`;
  const res = await fetch(url, { headers: { "User-Agent": "quiz-wiki/1.0 (local)" } });
  if (!res.ok) throw new Error(`Wikipedia extract HTTP ${res.status}`);
  const data = await res.json();
  const pages = data?.query?.pages ?? {};
  const page = Object.values(pages)[0];
  if (!page || page.missing !== undefined) return null;
  return { title: page.title, extract: page.extract ?? "" };
}

/** Fetch a short page summary (rest endpoint) for the description card. */
async function wikiSummary(title) {
  try {
    const url = `${WIKI_REST}/page/summary/${encodeURIComponent(title)}`;
    const res = await fetch(url, { headers: { "User-Agent": "quiz-wiki/1.0 (local)" } });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.extract || null;
  } catch {
    return null;
  }
}

function stripHtml(s) {
  return (s || "").replace(/<[^>]*>/g, "").replace(/&[a-z]+;/gi, " ").trim();
}

/** Merge several search-result arrays, dedup by title, preserving order. */
function mergeHits(arrays) {
  const seen = new Set();
  const out = [];
  for (const arr of arrays) {
    for (const h of arr || []) {
      if (!seen.has(h.title)) {
        seen.add(h.title);
        out.push(h);
      }
    }
  }
  return out.slice(0, 12);
}

function clampInt(n, min, max, fallback) {
  const v = Number.parseInt(n, 10);
  if (Number.isNaN(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

// ---------------------------------------------------------------------------
// API routes
// ---------------------------------------------------------------------------

app.get("/api/health", async (_req, res) => {
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { method: "GET" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const models = (data.models || []).map((m) => m.name || m.model);
    res.json({
      ok: true,
      ollama: OLLAMA_URL,
      model: OLLAMA_MODEL,
      modelAvailable: models.includes(OLLAMA_MODEL),
      models,
    });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message, ollama: OLLAMA_URL });
  }
});

// Step 1 — refine a raw subject into a clean, Wikipedia-grounded topic.
// One model call: correct spelling/wording into a clean search query, then
// take the top Wikipedia result for that query. The user can still edit the
// topic on the approve screen if the top result isn't what they wanted.
app.post("/api/refine", async (req, res) => {
  try {
    const subject = (req.body?.subject || "").toString().trim();
    if (!subject) return res.status(400).json({ error: "subject is required" });

    // Correct the raw query into a clean search term (survives typos).
    const corrected = await ollamaJSON(
      [
        {
          role: "system",
          content:
            "You correct a user's rough, misspelled, or jumbled search query into a clean search term " +
            "for an English Wikipedia article. Fix spelling and word order. Do NOT add commentary. " +
            "Return ONLY JSON: {\"query\": string}. Example: \"revoltion french\" -> {\"query\": \"French Revolution\"}.",
        },
        { role: "user", content: `User query: "${subject}"` },
      ],
      { temperature: 0.2, numPredict: 60 }
    );
    // Models don't always honor the exact key name — accept several.
    const cleanQuery =
      (corrected.query || corrected.topic || corrected.search || corrected.search_term || corrected.q || "").toString().trim() ||
      subject;
    console.log(`[refine] "${subject}" -> cleanQuery="${cleanQuery}"`);

    // Search Wikipedia with the corrected query, then the raw subject, merge.
    const hits = mergeHits([await wikiSearch(cleanQuery, 8), await wikiSearch(subject, 6)]);

    if (hits.length === 0) {
      const refined = await ollamaJSON(
        [
          {
            role: "system",
            content:
              "You refine a user's rough search query into a clean, well-known topic name. " +
              'Return ONLY JSON: {"topic": string, "description": string}. The description is one short sentence.',
          },
          { role: "user", content: `User query: "${subject}"` },
        ],
        { temperature: 0.3, numPredict: 120 }
      );
      return res.json({ ...refined, wikipediaTitle: null, searchResults: [] });
    }

    // Take the top result (the corrected query makes this reliable); the user
    // can edit on the approve screen if it's not the intended article.
    const wikipediaTitle = hits[0].title;

    // Enrich the description with Wikipedia's summary.
    let description = "";
    const summary = await wikiSummary(wikipediaTitle);
    if (summary) description = summary;

    res.json({
      topic: wikipediaTitle,
      description,
      wikipediaTitle,
      searchResults: hits,
    });
  } catch (e) {
    console.error("[/api/refine]", e);
    res.status(500).json({ error: e.message });
  }
});

// Step 2 — generate a quiz from the Wikipedia article for an approved topic.
app.post("/api/quiz", async (req, res) => {
  try {
    const wikipediaTitle = (req.body?.wikipediaTitle || "").toString().trim();
    const topic = (req.body?.topic || wikipediaTitle).toString().trim();
    if (!wikipediaTitle) {
      return res.status(400).json({ error: "wikipediaTitle is required (approve a topic first)" });
    }
    const count = clampInt(req.body?.count, 1, 20, 5);

    const page = await wikiExtract(wikipediaTitle);
    if (!page || !page.extract) {
      return res.status(404).json({ error: `No Wikipedia article found for "${wikipediaTitle}".` });
    }

    // Cap context length — prefill is fast, but smaller context trims prompt eval.
    const context = page.extract.slice(0, 6000);

    // Output budget: ~130 tokens per question (q + 4 options + short explanation).
    const numPredict = Math.min(2400, count * 160 + 80);

    const result = await ollamaJSON(
      [
        {
          role: "system",
          content:
            "You are a quiz writer. Using ONLY the Wikipedia article content provided, write factual multiple-choice questions. " +
            "Each question: exactly 4 short options, exactly one correct. Keep questions and options concise. " +
            "The explanation is ONE short sentence. No preamble, no commentary. " +
            "Return ONLY JSON with this exact shape: " +
            '{"questions":[{"question": string, "options": [string,string,string,string], "answerIndex": number, "explanation": string}]}. ' +
            "answerIndex is the 0-based index of the correct option. Generate exactly the requested number of questions.",
        },
        {
          role: "user",
          content:
            `Topic: "${topic}" (Wikipedia article: "${page.title}")\n` +
            `Number of questions: ${count}\n\n` +
            `Article content:\n"""\n${context}\n"""`,
        },
      ],
      { temperature: 0.6, numPredict }
    );

    const questions = normalizeQuestions(result, count);
    if (questions.length === 0) {
      return res.status(500).json({ error: "Model did not produce any valid questions. Try again." });
    }
    res.json({ topic: page.title, count: questions.length, questions });
  } catch (e) {
    console.error("[/api/quiz]", e);
    res.status(500).json({ error: e.message });
  }
});

/** Normalize/shuffle whatever the model returned into a clean question list. */
function normalizeQuestions(result, requested) {
  let qs = Array.isArray(result?.questions) ? result.questions : [];
  qs = qs
    .filter((q) => q && typeof q.question === "string" && Array.isArray(q.options))
    .map((q) => {
      const options = q.options.slice(0, 4).map((o) => String(o));
      if (options.length < 2) return null;
      // Resolve answerIndex from index or letter ("A"/"a") if needed.
      let idx = typeof q.answerIndex === "number" ? q.answerIndex : -1;
      if (idx < 0 && typeof q.answer === "string") {
        const letter = q.answer.trim().toUpperCase().charAt(0);
        if (letter >= "A" && letter <= "D") idx = letter.charCodeAt(0) - 65;
      }
      if (idx < 0 || idx >= options.length) idx = 0;
      // Shuffle options, track where the correct one lands.
      const correct = options[idx];
      const shuffled = shuffle(options);
      return {
        question: q.question.trim(),
        options: shuffled,
        answerIndex: shuffled.indexOf(correct),
        explanation: typeof q.explanation === "string" ? q.explanation.trim() : "",
      };
    })
    .filter(Boolean);
  if (qs.length > requested) qs = qs.slice(0, requested);
  return qs;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------------------------------------------------------------------
// Static frontend
// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, "public")));

/** Pre-warm the model so the first user request skips the ~10s cold load. */
async function prewarm() {
  try {
    const t0 = Date.now();
    await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: [{ role: "user", content: "Reply with the single word: ready" }],
        stream: false,
        think: THINK,
        keep_alive: KEEP_ALIVE,
        options: { num_predict: 5, temperature: 0 },
      }),
    });
    console.log(`  model pre-warmed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    console.warn(`  pre-warm skipped (Ollama unreachable): ${e.message}`);
  }
}

app.listen(PORT, () => {
  console.log(`\n  quiz-wiki running → http://localhost:${PORT}`);
  console.log(`  LAN            → http://<your-lan-ip>:${PORT}`);
  console.log(`  Ollama: ${OLLAMA_URL}  |  Model: ${OLLAMA_MODEL}  |  keep_alive: ${KEEP_ALIVE}\n`);
  prewarm(); // fire-and-forget; loads the model into GPU memory now
});
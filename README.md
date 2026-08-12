<div align="center">

# 🧠 gemmaquiz

**Turn any subject into a quiz — powered by a local Gemma model + Wikipedia.**

No cloud LLM. No API keys. No data leaves your network except Wikipedia lookups.

[![Node](https://img.shields.io/badge/node-%E2%89%A518-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Ollama](https://img.shields.io/badge/runs%20on-Ollama-22c55e?logo=ollama&logoColor=white)](https://ollama.com)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## ✨ What it does

Type a rough subject — misspellings welcome — and gemmaquiz:

1. **Refines it** with a local Gemma model into a clean Wikipedia topic
   (`revoltion french` → `French Revolution`) and asks you to **approve** it.
2. **Reads the real Wikipedia article** for that topic.
3. **Generates a multiple-choice quiz** — you choose 3 / 5 / 10 / 15 / 20 questions.
4. **Scores you** with instant feedback and a short explanation per question.

Everything runs on your machine. The model stays local via [Ollama](https://ollama.com); only Wikipedia article fetches go out to `en.wikipedia.org`.

```
  subject ──▶ gemma refines ──▶ you approve ──▶ wikipedia extract ──▶ gemma writes quiz ──▶ you play
 "revoltion french"        "French Revolution ✓"        article text            5 MCQs + explanations
```

## 🚀 Quick start

### Prerequisites

- [Node.js](https://nodejs.org) ≥ 18
- [Ollama](https://ollama.com) installed and running, with a Gemma model pulled:
  ```bash
  ollama pull gemma4:e2b   # fast default (~2x faster than gemma4:latest)
  # or, for max quality:
  ollama pull gemma4:latest
  ```

### Run it

```bash
git clone https://github.com/brbousnguar/gemmaquiz.git
cd gemmaquiz
npm install
npm start
```

Open **http://localhost:3000**. That's it.

### Open it from another device on your LAN

The server binds to all interfaces, so from another machine on the same network:

```
http://<your-machine-ip>:3000
```

If it won't connect, your OS firewall is likely blocking inbound port 3000 — allow it once and you're set.

## ⚙️ Configuration

All optional, via environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Web server port |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama API base URL |
| `OLLAMA_MODEL` | `gemma4:e2b` | Which local model to use |
| `OLLAMA_THINK` | `0` | Set `1` to enable the model's reasoning mode (slower, rarely better here) |
| `OLLAMA_KEEP_ALIVE` | `30m` | How long Ollama keeps the model loaded between requests |

```bash
# Example: max quality
OLLAMA_MODEL=gemma4:latest npm start

# Example: keep the model warm for an hour
OLLAMA_KEEP_ALIVE=60m npm start
```

> **Why `gemma4:e2b` by default?** Benchmarked on an Intel Arc GPU: `e2b` runs at ~28–32 tok/s vs ~16 tok/s for `latest` — roughly 2× faster, with more than enough quality for quiz generation. Switch back to `latest` any time for peak quality.

> **Why is thinking disabled?** Gemma is a *thinking* model — by default it spends tokens on internal reasoning. For structured JSON output like topic refinement and quizzes that reasoning adds latency without improving results, so `think: false` is the default. Flip `OLLAMA_THINK=1` if you want it.

## 🧱 Project layout

```
gemmaquiz/
├── server.js        # Express API + Ollama/Wikipedia glue
├── public/
│   ├── index.html   # single-page shell
│   ├── style.css    # modern, theme-aware (light/dark), responsive
│   └── app.js       # wizard: input → approve → quiz → results
├── package.json
└── LICENSE
```

Only runtime dependency: **Express**. The frontend is vanilla JS — no build step, no framework.

## 🔌 API

| Endpoint | Method | Body | Returns |
| --- | --- | --- | --- |
| `/api/health` | GET | — | Ollama reachability + available models |
| `/api/refine` | POST | `{ "subject": "revoltion french" }` | `{ topic, description, wikipediaTitle, searchResults }` |
| `/api/quiz` | POST | `{ "wikipediaTitle": "French Revolution", "count": 5 }` | `{ topic, count, questions[] }` |

### How topic refinement works

A rough query is refined in one model call + one Wikipedia search:

1. **Correct** — the model rewrites the raw query into a clean search term (`revoltion french` → `French Revolution`).
2. **Search** — Wikipedia is searched with the corrected term (and the raw term, merged) so there's always a good candidate.
3. **Pick** — the top Wikipedia result becomes the topic; you can **edit it on the approve screen** if it's not the article you meant.

This grounds the topic in an article that actually exists, while surviving messy input — no hallucinated topics.

## 🛠️ Tech

- **Backend:** Node.js + Express, ES modules, server-side `fetch`.
- **Model:** any Gemma via Ollama's `/api/chat` with JSON-constrained output (`format: "json"`).
- **Knowledge:** Wikipedia MediaWiki API (search + plain-text extracts) and REST summary endpoint.
- **Frontend:** hand-written HTML/CSS/JS, glassmorphism UI, automatic light/dark, mobile-friendly.

## 📄 License

[MIT](LICENSE) — do what you want.
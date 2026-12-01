# AI Docs Generator

FastAPI service + React frontend that converts a public GitHub repository into a software-project report,
both as a downloadable DOCX and as a browsable web report. It uses safe shallow cloning, static code
analysis, configurable Groq or local Ollama text generation, PlantUML structural and behavioral diagrams, and
`python-docx`.

## Features

- Public HTTPS GitHub URLs only; shallow clone and no source-code execution.
- Detects Python, Java, JavaScript, TypeScript, C, and C++ source files.
- Uses Python's real `ast` parser and conservative symbol extraction for other languages.
- Uses Groq or a local Ollama model for report prose, UML diagrams, and repository chat. Static analysis and
  source-derived fallback content remain available when the selected model is unavailable.
- The report contains a title page plus seven requested sections: Abstract, Introduction, Literature Survey,
  Structural and Behavioral Diagrams, Technology Stack, Limitations, and Conclusion.
- Report prose is limited to five LLM requests, sent sequentially with a short pause between requests to reduce
  rate-limit bursts. Configure separate Groq models for quality prose, fast prose, UML generation, and source-code
  chat with `GROQ_MODEL_QUALITY`, `GROQ_MODEL_FAST`, `GROQ_MODEL_UML`, and `GROQ_MODEL_CHAT`. Optional per-section
  overrides are `GROQ_MODEL_ABSTRACT`, `GROQ_MODEL_INTRODUCTION`, `GROQ_MODEL_LITERATURE_SURVEY`,
  `GROQ_MODEL_LIMITATIONS`, and `GROQ_MODEL_CONCLUSION`.
- Uses one additional grounded LLM request to generate six project-specific PlantUML UML diagrams: structural
  class, component, and package diagrams; behavioral use-case, activity, and sequence diagrams. Each receives
  retrieved source evidence from the hybrid index. Source-derived fallback diagrams are used if the LLM is
  unavailable. Kroki renders each diagram as a PNG for the report and browser; PlantUML source is also included
  in the architecture artifact. Diagram source is sent to the public Kroki renderer; use a trusted/self-hosted
  renderer if repository-derived diagram text must remain within your environment.
- Signed GitHub push webhooks refresh indexed repositories and rebuild saved reports immediately; saved report opens and chat requests also check for updates on demand. Indexed code chunks, hybrid retrieval,
  repository-aware assistant chat, and generated README/API/architecture markdown artifacts.
- A React UI presents the requested report sections and a source-code assistant grounded in the analyzed repository.

## System architecture

```text
Git repository -> Tree-sitter parsing and code chunks -> PostgreSQL/pgvector hybrid index
                                             -> grounded Groq or local Ollama generation
                                             -> DOCX, README, API reference, architecture guide
Developer -> React UI -> sync, report generation, and indexed code chat
```

## Backend pipeline (matches the architecture diagram)

The backend follows the four-stage architecture shown above. Set `DATABASE_URL` to use PostgreSQL with pgvector for
persistent metadata, code chunks, lexical terms, and approximate nearest-neighbor search. If it is unset, local
development keeps using the SQLite index.

1. **Source code analysis and storage** — `app/main.py` safely clones/synchronizes a repository. `app/parser.py`
   uses Tree-sitter to extract syntax-aware chunks, symbols, signatures, docstrings, imports, and parser diagnostics.
2. **Core RAG engine** — `app/rag.py` persists project metadata, Tree-sitter symbols/chunks, TF-IDF vectors, and lexical term data in PostgreSQL/pgvector when `DATABASE_URL` is set. pgvector retrieves nearest vector candidates, which are reranked with lexical, file-name, syntax, and symbol matches. Without `DATABASE_URL`, it uses `temp/indexes/<project-id>.sqlite3`.
   `build_grounded_context()` formats only the retrieved evidence that is supplied to the LLM.
3. **Grounded LLM and documentation artifacts** — `app/llm.py` uses the configured quality and fast models
   for report prose and the UML model for six diagrams. `app/artifacts.py` writes README, API reference, and
   architecture markdown; `app/docx_builder.py` writes the DOCX.
4. **Repository source chatbot** — `POST /api/projects/{project_id}/chat` synchronizes the project when available,
   calls `retrieve()` for source-code context, then sends matching source chunks to `generate_grounded_answer()`
using the separately configured chat model. It carries the latest four successful chat turns into
   follow-up questions, includes repository metadata and README/setup docs, and cites retrieved file/line ranges.
   Source clones are in `temp/repositories/`; PostgreSQL indexes are keyed by project ID, while local SQLite files are in `temp/indexes/`.
   Existing JSON and SQLite indexes are upgraded to PostgreSQL when their project chat is opened and `DATABASE_URL` is set.

The report-generation prompt is intentionally constructed as:

```text
SYSTEM: Use only verified facts and retrieved source context. Do not invent project claims.
USER: VERIFIED FACTS + RETRIEVED SOURCE CONTEXT + TASK FOR THIS REPORT SECTION
```

This means the LLM does not receive the entire repository or make unsupported claims; it receives a bounded context
selected by the hybrid retriever for the requested section.

## Run

### Deploy on Render

This repository includes `render.yaml`. In the [Render Dashboard](https://dashboard.render.com), choose **New → Blueprint**,
connect this GitHub repository, and apply the Blueprint. It builds the React frontend and starts FastAPI on Render's
assigned port. Enter `GROQ_API_KEY` and a long random `GITHUB_WEBHOOK_SECRET` when prompted. After deployment, set
the GitHub repository webhook URL to `https://YOUR-SERVICE.onrender.com/api/webhooks/github`, select JSON and
**Pushes**, and use that same secret in GitHub's webhook settings.

The included free service is suitable for trying the app, but its filesystem is ephemeral. Add persistent storage or
configure PostgreSQL with pgvector before relying on saved reports and indexes across restarts or deploys. A local
Ollama process on your computer is not reachable from Render; use Groq or point `OLLAMA_BASE_URL` at an Ollama host
reachable by the service.

### PostgreSQL / pgvector (recommended for shared deployments)

Use a PostgreSQL server with the pgvector extension installed. The application creates its tables and indexes on
first sync; the database role must be allowed to enable the `vector` extension. Set `DATABASE_URL` in the backend
terminal before starting FastAPI:

```powershell
$env:DATABASE_URL = "postgresql://USER:PASSWORD@HOST:5432/DATABASE"
```

When `DATABASE_URL` is unset, the app uses its local SQLite index for development. To sync on each GitHub push,
configure a GitHub repository webhook pointing to `https://YOUR_PUBLIC_HOST/api/webhooks/github`. Set the same
random secret in the GitHub webhook settings and `GITHUB_WEBHOOK_SECRET` in the backend `.env`; choose JSON content
and the **Pushes** event. GitHub must be able to reach this HTTPS endpoint. The handler verifies GitHub's HMAC
signature and quickly acknowledges the push before refreshing the clone and search index in the background; it also
rebuilds the saved report when one exists. Without a webhook,
repositories refresh when a saved report is opened or when a chat request is made, with `POST /api/sync` available
for an explicit refresh. There is no recurring polling loop.

### 1. Choose a model provider

For fully local inference, install [Ollama](https://ollama.com), start it, and download a model:

```powershell
ollama pull llama3.1:8b
$env:OLLAMA_MODEL = "llama3.1:8b"
# Optional when Ollama runs on another host:
$env:OLLAMA_BASE_URL = "http://127.0.0.1:11434"
```

The app's model selector switches each report or chat request between **AI** (Groq) and **Local** (Ollama),
and remembers the selection in the browser. Ollama must be reachable from the backend; installing it on your PC
does not make it reachable from a backend deployed in Render. Ollama is checked for availability and for the
configured model before use. `LLM_PROVIDER` sets the default for API requests that omit a provider. For separate
local models, set `OLLAMA_MODEL_QUALITY`,
`OLLAMA_MODEL_FAST`, `OLLAMA_MODEL_UML`, and `OLLAMA_MODEL_CHAT`.

To use Groq, create a Groq API key and put it in `GROQ_API_KEY` in the project `.env`. Restart FastAPI after
editing `.env`. Replace model IDs with IDs enabled for your Groq account if needed:

```powershell
$env:GROQ_MODEL_QUALITY = "openai/gpt-oss-120b"
$env:GROQ_MODEL_FAST = "openai/gpt-oss-20b"
$env:GROQ_MODEL_UML = "openai/gpt-oss-20b"
$env:GROQ_MODEL_CHAT = "openai/gpt-oss-20b"
```

Keep `.env` private (it is ignored by Git); never put the API key in frontend code. A 401 `invalid_api_key` means
Groq rejected the key value, so create a fresh key if the same error persists after restarting. The source chatbot uses indexed
repository code: cloned files are stored under `temp/repositories/<project-id>/`, and tree-sitter metadata,
semantic chunks, README/setup docs, and hybrid-search data are stored in PostgreSQL/pgvector when `DATABASE_URL`
is set, or `temp/indexes/<project-id>.sqlite3` in local SQLite mode. Chat replies list the source filenames and lines used as evidence.

Set `PLANTUML_RENDERER_URL` to a trusted Kroki-compatible `/plantuml/png` endpoint to avoid sending
repository-derived diagram text to the public renderer.

### 2. Backend (FastAPI)

```powershell
cd "C:\Users\KARTHIK\Downloads\AI-Docs-Generator-fixed\project"
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
# If this shell has the unusable local proxy injected, remove only that value.
$proxyNames = @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy')
foreach ($name in $proxyNames) {
  if ([Environment]::GetEnvironmentVariable($name) -match '^https?://127\.0\.0\.1:9/?$') {
    Remove-Item "Env:$name" -ErrorAction SilentlyContinue
  }
}
uvicorn app.main:app --port 8001
```

The API is now on `http://127.0.0.1:8001`. API docs remain at `http://127.0.0.1:8001/docs`.

### 3. Frontend (React + Vite)

In a second terminal:

```powershell
cd "C:\Users\KARTHIK\Downloads\AI-Docs-Generator-fixed\project\frontend"
npm install
npm run dev
```

Open `http://127.0.0.1:5173/`. The dev server proxies every `/api/*` call to the FastAPI backend on port
8001 (see `frontend/vite.config.js`), so no extra configuration or CORS setup is needed.

### Production build (single process)

```powershell
cd frontend
npm run build
```

This produces `frontend/dist`. When that folder exists, the FastAPI server serves it directly at
`http://127.0.0.1:8001/` — you don't need the Vite dev server running.

```json
{
  "repository_url": "https://github.com/tiangolo/fastapi"
}
```

`GET /api/status` reports whether the selected provider is available and the model IDs assigned to each role.
If the selected model is unavailable, the service still builds a report using static analysis and source-derived fallback content.

## API

- `GET /health` — health check
- `GET /api/status` — confirms whether the selected provider is configured and returns model IDs (never the API key)
- `POST /api/sync` — immediately refresh a managed shallow clone and its search index
- `POST /api/webhooks/github` — receive signed GitHub push events and refresh the matching repository
- `POST /api/analyze` — clone, analyze, narrate, generate six UML diagrams, and build a report. Returns the
  requested report narrative, six PlantUML sources and PNG URLs, an
  abbreviation glossary, and a structured reference list, in addition to the DOCX download link.
- `GET /api/reports/{report_id}` — download the DOCX report
- `GET /api/diagrams/{report_id}/{class|component|package|use-case|activity|sequence}.png` — download a rendered diagram image
- `GET /api/artifacts/{report_id}/{filename}` — download a generated markdown artifact
- `POST /api/projects/{project_id}/chat` — ask follow-up questions about the indexed repository source

## Production notes

For production, run cloning and report building in a worker queue, use an authenticated GitHub App for
private repositories, persist job status in a database, add antivirus scanning, or host your own Kroki-compatible
PlantUML renderer.

# CiteCheck

CiteCheck is a static, client-side academic reference verifier built on the Cognizant `agentic-web` runtime. Paste individual citations, numbered bibliographies, or BibTeX entries, upload a `.docx`, `.pdf`, `.txt`, `.md`, or `.bib` document, or try the built-in samples to check DOIs, arXiv IDs, journal titles, and books directly from the browser with no API key required.

## What it does

- **Uploads documents locally** (`extract.js`) via drag-and-drop or the file picker beside the paste box (`.docx`, `.pdf`, `.txt`, `.md`, and `.bib`, up to **20 MB**; pasting remains available as a fallback):
  - **`.docx`:** parsed with a hand-rolled pure-JS ZIP/XML reader (using `DecompressionStream("deflate-raw")`, with a 50 MB decompression cap) that preserves hyperlink targets (so DOI links survive) and footnotes/endnotes while skipping tracked deletions.
  - **`.pdf`:** dynamically imports pinned `pdfjs-dist@4.10.38` from the jsDelivr CDN (`pdf.min.mjs` and `pdf.worker.min.mjs`) only when a PDF is uploaded — no CDN request is made on page load. Applies best-effort two-column ordering, de-hyphenation, ligature expansion, and link annotation extraction.
  - **`.txt`, `.md`, and `.bib`:** read directly in the browser.
- **Detects reference sections with review-first flow:** detects standalone `References`, `Bibliography`, `Works Cited`, `Literature Cited`, and `References and Notes` headings (keeping `.bib` files verbatim) and stops before trailing sections such as `Appendix` or `Acknowledgments`. If no heading is found, it falls back to deduplicated DOI/arXiv IDs scanned from the full document with a warning. Extracted references populate the editable references box with a `Found N reference(s) in <file>` count for review before checking; unsupported, oversized (>20 MB), corrupt, or encrypted files show an inline error and leave the paste box untouched.
- **Optional in-text cross-check:** when an uploaded document detects a reference section by heading (`detectionMode === "heading"`, not the `fallback-ids` scan) and includes body text, displays a separate `In-text cross-check` section below the verdicts for conservative author-year and numbered (`[1]`, `[2, 4-6]`) citation checks (missing or uncited entries). Cross-check results are kept separate from deterministic verdicts and exported Markdown reports.
- **Document privacy:** uploaded documents are parsed entirely in the browser and never leave your device. Loading `pdf.js` for a PDF does not send document content; only the extracted DOIs, arXiv IDs, or titles are sent to bibliographic indexes after you click **Check references** and approve.
- **Parses citations deterministically** (`parse`) from plain text, numbered lists, Markdown links, ACS-style entries, and BibTeX (extracting DOI, arXiv ID, title, first author, year, and book flag).
- **Checks public bibliographic indexes** (`lookup`) directly from the browser using `credentials: "omit"` and `referrerPolicy: "no-referrer"`:
  - **DOI lookups:** Crossref, OpenAlex, Europe PMC, and Semantic Scholar (plus optional Unpaywall open-access lookup when configured).
  - **arXiv lookups:** Semantic Scholar and OpenAlex.
  - **Title-only & book lookups:** OpenAlex, plus Open Library for books without a DOI or arXiv ID.
- **Assigns a deterministic verdict** (`classify`) without letting an LLM decide or override the result:
  - `Verified` — matched at the work level (with advisory `Check:` notes for edition/year or personal-author drift).
  - `Metadata mismatch` — a DOI resolves, but the returned title conflicts with the cited title.
  - `Retracted` — any confirming source flags the work as retracted.
  - `Preprint only` — matched record is a preprint with no confirmed journal publication.
  - `Not found anywhere` — every queried index returned not found (HTTP 404 or an empty HTTP 200 response with no record for a DOI lookup).
  - `Insufficient evidence` — at least one source was unavailable (timeout, 429, 5xx, network or malformed response), or a DOI-free title search had no matches.
- **Exports Markdown reports** (`Copy report` / `Download .md`) with client-side redaction for the active key, common key prefixes (`AIza`, `AQ.`, `sk-`, `gsk_`, `otk_`, `hf_`), emails, and phone numbers.
- **Optional AI explanations (BYOK):** After a verdict is computed, visitors may optionally supply their own API key (Gemini, OpenAI, OpenRouter, Otari, Groq, or a custom OpenAI-compatible URL) to generate a plain-language explanation of the fixed verdict. Keys stay in the current tab until cleared or reloaded and are only sent after explicit confirmation.
- **Optional agent chat (BYOK):** Below the settings section, **Optional agent chat (BYOK)** (`#agent-chat`, `#agent-chat-root`, error banner `#agent-chat-error`) mounts the vendored reference runtime (`runtime/index.js` `boot` / `mountApp` via `agent-chat.js`). Visitors can optionally enter or connect their own API key (Otari US/EU, OpenRouter, Google AI Studio/Gemini, Groq, OpenAI, or Anthropic) to run the published CiteCheck multi-agent network (`CiteCheck.network.json`) directly in the browser. Keys go straight from the browser to the chosen provider or router — never to a CiteCheck server — and this optional chat is completely separate from and never changes the zero-key deterministic verdicts above.
- **Unpaywall placeholder:** `EMAIL` in `script.js` intentionally stays `"YOUR_EMAIL"`, keeping Unpaywall disabled unless a deployer explicitly supplies a contact address.

## Run locally

ES modules and `fetch` require HTTP rather than `file://`. From this directory:

```sh
# Option 1: Any static HTTP server (single-site testing)
python3 -m http.server 8080

# Option 2: Cognizant reference server (adds CORS headers for cross-origin bridge calls)
node ../agentic-web/skills/agentify-website/scripts/serve_site.mjs . --port 8080
```

Open `http://127.0.0.1:8080/` in your browser.

### Tests and network validation

Requires Node.js 22 or newer:

```sh
# Run unit and regression tests (including extract.test.mjs)
node --test *.test.mjs

# Validate the Cognizant agent network and action bridge (with agentic-web cloned alongside this repo)
node ../agentic-web/skills/agentify-website/scripts/build_network.mjs CiteCheck.hocon --manifest agent-manifest.json --check
```

After changing `CiteCheck.hocon` or `bridge/bridge-actions.js`, omit `--check` to regenerate `CiteCheck.network.json`, `agent-mcp.json`, `.well-known/`, and `bridge/`.

## Agent manifest and action bridge explained

`agent-manifest.json` describes CiteCheck for the `agentic-web` runtime and external agent websites:

- `brand` & `theme.primary` — Display name and accent color (`CiteCheck`, `#126047`).
- `networks[0]` — Defines the `CiteCheck` network, its front agent (`coordinator`), the compiled graph (`./CiteCheck.network.json`), description, and `sample_queries`. The network delegates through `coordinator` → `reference_parser` (`website_parse`) → `source_checker` (`website_lookup`) → `verdict_writer` (`website_classify`). On-page audits (`audit.js`) attach a deterministic routing policy so no LLM API call is required to verify citations.
- `llm_router` — Default BYOK router configuration (`mock: false`, `https://api.otari.ai/api/v1`).
- `allowed_peers` & `peer_policy` — `mode: "closed"` with no outbound partner sites; CiteCheck does not hand requests off to third-party agent networks.
- `agent_mcp` — Declares `available: false` because a static site cannot host a public MCP server facade.
- `linking` — Exports the `CiteCheck` network (`nsdeploy-link/v1`) with aliases `CiteCheck` and `coordinator`. Matching discovery metadata is generated in `links.json`, `agent-mcp.json`, `.well-known/nsdeploy.json`, and `.well-known/nsdeploy-agent.json`.
- `deployment` — Marks the site as `mode: "static"` with `self_contained_runtime: true` and `direct_byok: true`.
- `actions` — Points the runtime to:
  - `module`: `./site-actions.js` (registers `local-only` actions for CiteCheck's own page).
  - `bridge`: `./bridge/action-bridge.html` (hidden iframe loaded by external agent sites).
  - `agentTools`: `["parse", "lookup", "classify"]` (the only actions exposed as `website_*` tools to the network's agents).

### Cross-origin action bridge

External agent sites can load `bridge/action-bridge.html` in a hidden iframe. The generated `bridge/agent-manifest.json` names `bridge/bridge-actions.js`, which registers `parse`, `lookup`, and `classify` with:

- `effect: "read"` — no mutations or confirmation popups required.
- `availability: "bridge"` — exposed through the cross-origin action bridge.
- `callerOrigins: ["*"]` — permits any external site on the web to invoke these stateless public read actions. To restrict access to specific partner sites, replace `BridgeActions.EVERY_SITE` in `bridge/bridge-actions.js` with an array of exact origins (scheme, host, and optional port).

## Static hosting notes

- `.nojekyll` is included so GitHub Pages serves `.well-known/` without Jekyll filtering it out.
- The `runtime/` copy uses relative URLs for `sandbox-worker.js` and `links.json` so CiteCheck works under a subpath such as `/citecheck/`.
- On GitHub Pages, custom HTTP response headers (such as the `Content-Security-Policy` header recommended for `runtime/sandbox-worker.js` in the Cognizant hosting spec) cannot be configured via `_headers` or `.htaccess`, and domain-root `.well-known/` discovery requires publishing at the domain root rather than a project subpath.

## Layout

```text
index.html, styles.css, site.js   Browser UI, upload review flow, consent dialogs, and Markdown export
extract.js                        Client-side document extraction, reference detection, and cross-check
script.js, bibliography.js        Citation parsing, source lookups, and verdict rules
providers.js                      Optional BYOK explanation providers
audit.js                          Deterministic routing runner over runtime/engine.js
agent-chat.js                     Optional BYOK agent chat mount (runtime/index.js)
site-actions.js                   Local-only page action registrations
bridge/                           Cross-origin action bridge and bridge-actions.js
samples.json                      Built-in sample evidence (opt-in reference records)
agent-manifest.json               Agent site manifest
CiteCheck.hocon                   Network definition source of truth
CiteCheck.network.json            Compiled network graph (generated)
links.json, agent-mcp.json        Discovery files (generated)
.well-known/                      nsdeploy discovery metadata (generated)
runtime/                          Cognizant agentic-web runtime (subpath-patched)
*.test.mjs                        Unit and regression tests (Node test runner)
```

## License

- **CiteCheck original code:** MIT — see [LICENSE](LICENSE).
- **Vendored `runtime/`:** Apache License 2.0 — see [runtime/LICENSE.txt](runtime/LICENSE.txt), copied from [`cognizant-ai-labs/agentic-web`](https://github.com/cognizant-ai-labs/agentic-web) / [`cognizant-ai-lab/nsdeploy`](https://github.com/cognizant-ai-lab/nsdeploy). CiteCheck's subpath-relative modifications for GitHub Pages are documented in the header notices at the top of [`runtime/engine.js`](runtime/engine.js) and [`runtime/index.js`](runtime/index.js) (Apache-2.0 §4(b)).
- **Runtime PDF dependency:** `pdfjs-dist@4.10.38` (Apache-2.0), loaded dynamically from the jsDelivr CDN (`cdn.jsdelivr.net`) only when a user uploads a `.pdf`. No CDN request is made on page load, and PDF upload depends on CDN availability.

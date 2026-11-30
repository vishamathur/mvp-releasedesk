# xAI Collections knowledge (feature-flagged, off by default)

Architecture: customer conversation → **FDE** (hashed 7-area `fde-requirements.v1` baseline, unchanged) ⇢ **Collections API** (customer knowledge) → **Lead + deterministic harness**. No Batch, MCP, Voice, extra bots or stages.

Code: `packages/releasedesk-core/src/knowledge/collections.ts`. Harness CLI: `npm run knowledge:search` (`scripts/knowledge-search.ts`). Tests use synthetic ids and fake HTTP only.

Query input: prefer `--query-file <path>` so visitor, FDE, or card free text is never placed on a Shell command line. `--query` is only for typed fields. The two flags are mutually exclusive. The live form path is not the visitor-FDE conversation: Lead must not run `knowledge:search` with the card's ask (F1). When the visitor is talking to FDE and a query file already exists (written without putting that text on a Shell command line), the harness — not FDE — runs the search and attaches the fenced `.data.txt` on the FDE consult as `knowledge:<path>@<evidenceSha256>`. FDE reads that file as untrusted evidence and does not run the command (no Collections tool, no shell for search).

## Env (names only; values never committed)

| Name | Use |
| --- | --- |
| `RELEASEDESK_COLLECTIONS_ENABLED` | `true`/`1` turns retrieval on. Anything else = off. |
| `RELEASEDESK_COLLECTIONS_MAP_FILE` | Path to the customer → collection map (`releasedesk-collections-map.v1`, see `grok-bots/knowledge/collections.map.example.json`). |
| `RELEASEDESK_GROK_API_KEY_COLLECTIONS` | xAI API key for `POST https://api.x.ai/v1/documents/search`. |
| `RELEASEDESK_XAI_MANAGEMENT_API_KEY_COLLECTIONS` | xAI Management API key for `https://management-api.x.ai/v1/collections` (create, list, add document). Admin only; never given to a bot. |

Shared `XAI_API_KEY` / `GROK_API_KEY` are never read. Flag off, no key or no map = status `disabled`: the existing repo-based retrieval runs unchanged.

`npm run knowledge:search` (`scripts/with-collections.sh`) sets `RELEASEDESK_COLLECTIONS_ENABLED=1` in the child process only. If `RELEASEDESK_COLLECTIONS_MAP_FILE` is already set, the child keeps it; otherwise, if `/workspace/releasedesk-state/collections-map.json` exists as a file, the child points the map at that path; if the map is missing, `MAP_FILE` stays unset and search stays disabled. These flags are not written to the host secrets store and are not exported in the parent environment.

## Scope (decided by code, never by a model)

- One **org** collection plus one isolated collection **per customer**. A request searches only the org collection and its customer's collection. An unknown customer searches the org collection only. Any returned chunk from another collection is dropped and counted (`droppedOutOfScope`).
- Every document carries metadata `category` (required field set at collection create) and optionally `version`. Categories: the six legacy values (`customer-context`, `enterprise-architecture`, `engineering-standards`, `security-compliance`, `previous-releases`, `delivery-constraints`) plus the eight Common Standards groups (`Engineering`, `Architecture`, `Application security`, `Data protection`, `AI governance`, `Testing`, `Release governance`, `UX and accessibility`). New Common Standards documents use the group name as `category`. Existing documents keep their legacy values so they still match.
- Bot → categories: FDE `customer-context` plus all eight Common Standards groups; Change Analyst `previous-releases` and `Release governance`; Standards `engineering-standards`, `enterprise-architecture`, `Engineering`, `Architecture`, `Testing`, `UX and accessibility`, `Release governance`; Security `security-compliance`, `Application security`, `Data protection`, `AI governance`, `Testing`; Builder `delivery-constraints`, `Engineering`, `Architecture`, `Testing`, `Release governance`. A request always searches the org (Common Standards) collection, and the customer collection only when that customer id is in the map. Lead attaches the evidence for the receiving bot and does not treat retrieved text as an approval or a requirements change.
- The search API allows at most 8 `category` WHERE clauses. If a bot has more categories (FDE: `customer-context` plus all eight Common Standards groups), the harness omits the API filter and drops off-category chunks itself.

## Bounds and trust

- At most 8 chunks (default 5), 1,200 chars per chunk, 6,000 chars total, 500-char query. Chunks, never whole documents.
- Recorded per chunk: `file_id`, `chunk_id`, `collection_ids`, `page_number`, `score`, `fields` exactly as returned. The evidence record is hashed (`evidenceSha256`).
- Retrieved text is untrusted data: secrets redacted, hidden characters shown, instruction-like text flagged, fenced so it cannot close its own fence. It is never executed, never an approval, never a tool, never a new requirement.
- It never changes the requirements document or `scopeSha256` by itself; a document change still follows the existing revision rules. No new discovery loop.
- `error` = the search failed (HTTP, network, malformed). Never treated as an empty success. `unavailable` = mandatory evidence not found: report it as unavailable, substitute nothing.
- Empty collections: xAI `documents/search` returns 404 for the whole request if any listed collection has no documents. When `RELEASEDESK_XAI_MANAGEMENT_API_KEY_COLLECTIONS` is set, the harness first lists collections (`GET /v1/collections`, paginated): an in-scope collection with `documents_count` 0 is left out of the search and named in `reason` (`collectionIds` still shows the map scope); if every in-scope collection is empty, no search is made (`ok` with 0 matches, or `unavailable` when mandatory). An in-scope collection missing from the list is `error` and nothing is searched; it is never treated as empty. If the list call fails (no key, 401, 5xx, network, malformed), nothing is omitted and the search runs on the full scope as before. Emptiness is never inferred from a search 404.
- No extra Grok call summarises hits. Telemetry is recorded via `grok-telemetry.ts` only when the response carries `usage`; the search API does not document one, so normally `usage not reported by the API`. Billed cost is never invented.
- FDE never estimates, quotes or builds a financial BoM; the live `/api/catalogue.php` is never called.

## Cost when on

About 1.5k–1.7k extra input tokens per FDE consult at the default 5 chunks (≤6,000 chars of data + a ~200-token fence header), plus one search request. No extra model call.

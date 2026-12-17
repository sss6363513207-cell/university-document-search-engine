# Gate-1 implementation and acceptance traceability

The following is an engineering **mapping**, not a certification that all acceptance tests passed. Derived from the uploaded workbook's FR-01–FR-12, NFR-01–NFR-08 and acceptance sheet (pages 3–5 and 8).

| ID | Engine(s) | Implementation | Verification/status |
|---|---|---|---|
| FR-01 | E1/E4 | Upload accepts PDF, DOC/DOCX, PPT/PPTX for authenticated users | File-format smoke tests for PDF/DOCX/PPTX; live upload needed |
| FR-02 | E1 | Size + extension + structural validation before DB job; error messages | Unsupported unit test; corrupt/oversize API boundary tests needed |
| FR-03 | E3/E4 | Private source file plus `documents` metadata and download | SQL and file download integration needed |
| FR-04 | E1/E3 | File + document and **one** `processing_jobs` row per upload transaction | Unique constraint + SQL audit; live test needed |
| FR-05 | E1/E2 | Python extract, NFKC lowercase tokenize/positions | Python tests and real PDF→E2 smoke passed |
| FR-06 | E2/E3 | Atomic replacement in persistent postings; `READY` at commit | Transaction mock tests passed; restart with live DB needed |
| FR-07 | E2 | Keyword, AND/OR/NOT, parentheses, positional quoted phrase | Node tests passed |
| FR-08 | E2/E3/E4 | TF-IDF Top-K result with title, excerpt snippet and metadata | Node ranking test passed; end-to-end snippets need verification |
| FR-09 | E3/E4 | Shared SQL permissions and authorized candidate universe / recheck download | Node permission-universe test passed; role matrix integration required |
| FR-10 | E4 | Admin document metadata edit/delete, job/status dashboard | UI/API implemented; test on running app |
| FR-11 | E1/E3/E4 | Persistent job failures, retry attempts, stale lease recovery, admin Retry | Code and schema implemented; injected-failure E2E test required |
| FR-12 | E1/E3/E4 | Worker count, queue stats, shared PG `SKIP LOCKED` claims | Stretch — actual horizontal scaling demonstration not provided |
| NFR-01 | E2 | Bounded query terms; Top-K; benchmark script | **NOT VERIFIED**: run benchmark and record p95/hardware |
| NFR-02 | E3 | PostgreSQL persistent index | **NOT VERIFIED**: restart service and compare indexed results |
| NFR-03 | E3/E4 | JWT and centralized document access rules | **NOT VERIFIED**: test denial across student/department/owner/Admin |
| NFR-04 | E1 | Concurrent child processes configured via `WORKER_CONCURRENCY=2` | **NOT VERIFIED**: live overlap evidence needed |
| NFR-05 | E4 | UI status, upload errors, query syntax errors, SSE | Manual usability testing required |
| NFR-06 | E3 | Unique `(term,document_id)` and atomic replace | Unit transaction test; live reindex-count check needed |
| NFR-07 | E1/E2/E4 | Safe corrupt input/errors and error middleware | Partial unit tests; unavailable DB/storage failure tests required |
| NFR-08 | E3/E4 | `audit_events` for login, admin mutations and denials | Live audit queries required to verify complete event coverage |

## Manual acceptance runbook

1. **Upload (FR-01–FR-04):** Upload a valid PDF, DOCX and PPTX; for DOC/PPT ensure `soffice` is installed; verify each accepted upload creates *exactly one* processing job, then READY. Upload a `.exe`, a truncated `.pdf`, a corrupt DOCX and a file over 10 MB; all must be rejected before a job exists.
2. **Search (FR-05–FR-08):** Upload two small documents with `machine learning` as adjacent words in only one. Search `machine AND learning`, `machine OR learning`, `"machine learning"`, and `machine AND NOT security`; inspect order, metadata and snippet.
3. **Permissions (FR-09/NFR-03):** Create Student A and B in different departments, upload PRIVATE and DEPARTMENT docs, then attempt search/list/download with each account. Require zero unauthorized titles/snippets/file bytes. Admin should see both.
4. **Admin (FR-10/NFR-08):** Edit title/permission, delete a document, retry a failed job. Inspect `unidoc.audit_events` for actor, time, action, outcome.
5. **Retry (FR-11):** Temporarily prevent worker execution (e.g. invalid `PYTHON_BIN`), queue an upload after validation with valid config then restart with invalid worker, cause transient job failure, restore Python, and confirm successful retry without duplicate postings. This requires a carefully isolated test database and should not be done on your live data.
6. **Persistence (NFR-02/NFR-06):** Search for an indexed term, restart Node, search again, run Admin Reindex, and verify `SELECT COUNT(*) FROM unidoc.postings WHERE document_id=...` remains consistent.
7. **Concurrency (NFR-04):** Upload two nontrivial documents while worker concurrency is 2. Observe active worker processes and `RUNNING` jobs concurrently; record screenshot/logs.
8. **Latency (NFR-01):** Use `scripts/benchmark.mjs` with a typical query against a documented dataset, >=100 timed iterations, and record hardware plus p95. Target ≤2 s.
9. **Usability/robustness (NFR-05/NFR-07):** Empty query, malformed quote, no matches, expired JWT, unavailable database, corrupt document, and missing source-file tests should show helpful errors without exposing paths or secrets.

# Architecture: Four Engines (Gate-1 S1)

## Technical decomposition (not screen-based)

**E1 — Multi Process Document Processing:** A Node coordinator is the **OS parent**, spawns independent Python child processes for validation and extraction, communicates via JSON on stdout/stderr IPC, applies timeouts, and safely uses a configurable concurrency limit. Python handles PDF, DOCX, PPTX directly; legacy DOC/PPT via LibreOffice conversion. Job ownership/attempts are durable in E3.

**E2 — Search & Retrieval:** Stateless JS evaluator tokenizes and normalizes queries, uses postings/positions for Boolean/phrase matching, computes smoothed TF-IDF relevance scores and returns Top-K matches. It does **not** own storage or authorization.

**E3 — Persistent Index & Data:** PostgreSQL `unidoc` schema owns documents, file paths, document statistics, normalized terms, positional postings, snippets, durable jobs, failures and audit records. Index replacement occurs in one transaction. `FOR UPDATE SKIP LOCKED` ensures exclusive job claims across concurrent API instances. Document access is expressed in one SQL predicate.

**E4 — Search & Control Interface:** React/Vite client and Express REST API, login/registration/JWT auth, user and department access policy, upload file handling, status SSE and admin management. E4 is **not** the indexing or ranking algorithm.

## Interface contracts

| Caller | Callee | Data |
|---|---|---|
| E4 upload | E1 preflight | File path → valid format or error |
| E4 coordinator | E3 | Claim job (`id`, `document_id`, `stored_filename`), lock and update state |
| E4 parent | E1 worker | `python worker.py --process FILE` → JSON `{document_length, terms: {word: [positions]}, extracted_text}` |
| E4 coordinator | E3 | Atomic `persistIndex(documentId, result)` |
| E4 query route | E3 | Authorized READY document IDs + query term postings |
| E4 query route | E2 | Query, authorized docs, postings → ranked matched document IDs/scores |
| E4 query route | E3 | Fetch result snippets by *matched* IDs only |
| React | E4 | Authenticated HTTP/JSON; bearer-authenticated SSE via `fetch` stream |

## Job lifecycle

```text
  QUEUED -> RUNNING -> SUCCEEDED
                |
                +-- transient failure -> RETRY_WAIT -> RUNNING (up to three attempts)
                +-- permanent failure / exhausted retries -> FAILED -> Admin Retry -> QUEUED
```

- A document's user-facing status is `PENDING`, `PROCESSING`, `READY` or `FAILED`.
- Failures are logged in `job_failures`; admins can see their context and retry them.
- Stale worker leases (older than 150 seconds) are reset to QUEUED, allowing recovery after process death.
- The parent enforces up to `WORKER_CONCURRENCY` concurrent child processes per backend instance.
- Atomic PostgreSQL commits prevent partially indexed READY documents; repeated indexing deletes and replaces document postings in the same transaction.
- Authentication and administrative mutations write `audit_events`.

## Authorization

JWT is verified by E4 before SQL access. An authorized set is generated **before** E2 search evaluation. The E3 access policy is shared by list and detail lookup:

```text
ADMIN: all
PUBLIC or UNIVERSITY: any authenticated user
DEPARTMENT: same department
PRIVATE or RESTRICTED: document owner
```

File routes query the authorized document again, then `sendFile` from the private upload directory. The HTTP response never reveals server storage paths.

## Risk boundaries

Index may grow large: this demonstrator retrieves postings for up to 20 query terms and visible document IDs; benchmark large datasets before claiming ≤ 2 s p95. Worker IPC JSON currently has a 32 MB cap; extraction tokens 200k and file bytes 10 MB. Future production: external message broker, bounded worker memory, anti-malware inspection, observability/alerts, HTTPS, backups, RBAC administration, retention policy and load tests.

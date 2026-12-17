# University Document Search Engine with Persistent Indexing

**Gate-1 S1 requirements-aligned rebuild** — a standalone four-engine educational project based on the uploaded *Gate-1 review (1).docx* requirements workbook (23 October 2026). The existing `university-document-search` repository is **not overwritten**.

## 1. Engineering boundaries (from the Gate-1 review)

| Engine | Course | Responsibility | Implementation |
|---|---|---|---|
| **E1: Multi Process Document Processing** | OS | Parent/child workers, IPC, file validation, text extraction, concurrency and recovery | `engines/engine-1-document-processing/worker.py` plus E4 parent worker coordinator |
| **E2: Search & Retrieval** | DSA | Inverted-index Boolean AND/OR/NOT, **quoted phrases**, TF-IDF and Top-K | `engines/engine-2-search-retrieval/src/search.mjs` |
| **E3: Persistent Index & Data** | DBMS | PostgreSQL documents/terms/position postings, atomic commits and durable jobs | `engines/engine-3-persistent-index/` |
| **E4: Search & Control Interface** | Web | React UI, Express REST API, JWT, document permissions, audit log and SSE | `engines/engine-4-search-control-interface/` |

### Document pipeline

```text
Student/Faculty/Admin -> E4 upload and authentication
  -> E1 format/structural preflight -> original file on disk
  -> E3 document + one QUEUED job committed in same transaction
  -> E4 Node worker coordinator claims from PostgreSQL (up to two parallel child processes)
  -> E1 Python worker extracts PDF/DOC/DOCX/PPT/PPTX content and returns terms+positions via stdout JSON IPC
  -> E3 atomically replaces postings, stores snippet text, marks READY and SUCCEEDED
  -> reindexing never produces duplicate logical postings; failures and retries are durable
```

### Search pipeline

```text
E4 authenticated query -> E3 SQL selects only permitted READY documents
  -> E3 fetches posting lists for query terms and permitted document IDs
  -> E2 validates syntax and executes Boolean/positional phrase retrieval + TF-IDF Top-K
  -> E3 fetches excerpts only for ranked result IDs -> E4 returns authorized title/metadata/snippet
  -> preview or download rechecks E3 document permissions
```

## 2. Prerequisites (Mac)

- PostgreSQL 18 (your pgAdmin server already shows it; versions 14+ supported)
- Node.js **20+** and npm, Python **3.10+**
- `npm` packages (installed separately in backend and frontend)
- Python packages: `pypdf`, `python-docx`, `python-pptx`
- **LibreOffice for legacy `.doc` / `.ppt` only.** PDF/DOCX/PPTX do not require it. On macOS with Homebrew: `brew install --cask libreoffice`. Add `soffice` to PATH if needed:

```bash
export PATH="/Applications/LibreOffice.app/Contents/MacOS:$PATH"
soffice --version
```

Scanned PDFs without embedded text need OCR, which is **out of scope** for this implementation. Maximum accepted upload: 10 MB. PDF page limit: 500.

## 3. Get started from the downloaded ZIP

1. Unzip **`university-document-search-gate1.zip`** to your Mac's Downloads folder.
2. Open **Terminal** and run:

```bash
cd ~/Downloads/university-document-search-gate1
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r engines/engine-1-document-processing/requirements.txt
```

3. Use the PostgreSQL database **`university_search`** that you already created in pgAdmin. **A database alone has no tables**; the migration below creates schema `unidoc` and all tables. No need to create tables manually.

4. Configure the Express backend:

```bash
cd engines/engine-4-search-control-interface/backend
cp .env.example .env
openssl rand -hex 32
```

Open `.env` in a text editor and change `DATABASE_URL` to your actual PostgreSQL login and `JWT_SECRET` to the random 64-character hex text from `openssl`. Example (replace with *your* credentials, do not paste passwords into chat):

```dotenv
DATABASE_URL=postgresql://postgres:YOUR_DB_PASSWORD@localhost:5432/university_search
JWT_SECRET=REPLACE_WITH_THE_RANDOM_HEX_STRING
PORT=5001
FRONTEND_ORIGIN=http://localhost:5173
PYTHON_BIN=python3
WORKER_CONCURRENCY=2
```

If your password contains URL-special characters (`@`, `#`, `:`, `/`, etc.), percent-encode them in the URL, or create an application-specific PostgreSQL user with appropriate database privileges. Keep `.env` private and never commit it.

5. Install dependencies, create the schema and tables, then create an administrator:

```bash
npm install
npm run migrate
```

Expected output contains:

```text
Applied 001_init.sql
Applied 002_gate1_jobs_and_audit.sql
Engine 3 database initialized: university_search / unidoc
```

To create the admin with no plaintext password in shell history (macOS **zsh**):

```bash
export ADMIN_EMAIL=admin@university.edu
export ADMIN_FULL_NAME='University Admin'
read -s 'ADMIN_PASSWORD?Enter a unique admin password (12+ chars): '
echo
export ADMIN_PASSWORD
npm run seed:admin
unset ADMIN_PASSWORD
```

6. Start the backend (leave this Terminal open):

```bash
npm run dev
```

7. Open a **second Terminal** and start React:

```bash
cd ~/Downloads/university-document-search-gate1/engines/engine-4-search-control-interface/frontend
cp .env.example .env
npm install
npm run dev
```

Open **http://localhost:5173** in your browser, sign in as Admin, upload a document and watch it change from `PENDING` / `PROCESSING` to `READY`. Search with `"machine learning" OR networks` after indexing completes.

> If your project was unzipped somewhere other than Downloads, adjust the two `cd` paths. Backend and frontend require separate Terminal windows.

## 4. Verify your database in pgAdmin 4

Expand: **Servers → PostgreSQL 18 → Databases → university_search → Schemas → unidoc → Tables**. Right-click `Schemas` and choose **Refresh** after migration.

You should see these **10 tables**:

```text
departments, users, documents, terms, postings,
document_statistics, document_contents, processing_jobs,
job_failures, audit_events
```

In pgAdmin's Query Tool connected to **university_search**, run:

```sql
SELECT current_database();
SELECT schema_name FROM information_schema.schemata WHERE schema_name='unidoc';
SELECT table_name FROM information_schema.tables
  WHERE table_schema='unidoc' ORDER BY table_name;
SELECT id, title, status, access_level FROM unidoc.documents ORDER BY id DESC LIMIT 10;
SELECT state, attempts, last_error FROM unidoc.processing_jobs ORDER BY id DESC LIMIT 10;
```

If `unidoc` is missing, return to backend Terminal and run `npm run migrate`. **Do not run arbitrary copied table definitions alongside the migrations:** use the project's migration files as the one source of truth.

To test department-only access, create department records in pgAdmin's Query Tool:

```sql
INSERT INTO unidoc.departments(name)
VALUES ('Computer Science'), ('Administration')
ON CONFLICT (name) DO NOTHING;
SELECT id, name FROM unidoc.departments ORDER BY id;
```

Assign user departments only as a privileged administrator (never expose that operation to public registration). For example, inspect `unidoc.users` and update `department_id` in pgAdmin.

### Alternative: initialize from psql

Run from the project root after configuring DB access (or use absolute paths within a `psql` session):

```bash
psql -d university_search -f engines/engine-3-persistent-index/migrations/001_init.sql
psql -d university_search -f engines/engine-3-persistent-index/migrations/002_gate1_jobs_and_audit.sql
```

## 5. Accounts, permissions and file types

- Public registration creates a **STUDENT** account. The SRS allows authorized students to upload; this implementation permits authenticated **STUDENT, FACULTY and ADMIN** uploads, because the user stories and diagram also include faculty.
- Admin roles can only be created using `npm run seed:admin`. Promote a registered faculty account from the backend directory:

```bash
TARGET_EMAIL=faculty@example.edu TARGET_ROLE=FACULTY npm run set-role
```

- `PUBLIC` and `UNIVERSITY`: any **authenticated** user can view.
- `DEPARTMENT`: only same-department users or Admin.
- `RESTRICTED` and `PRIVATE`: only the uploader or Admin.
- Search, library, preview and download all recheck or apply the same database permission predicate.
- PDFs preview in-browser; for DOC/DOCX/PPT/PPTX the Open action downloads the original, since browsers generally don't render Office formats natively.

## 6. Search examples

| Query | Meaning |
|---|---|
| `computer network` | Both words (implicit AND) |
| `machine AND learning` | Both terms |
| `"machine learning"` | Terms adjacent in the same order |
| `(database OR postgres) AND index` | Grouping and AND |
| `network AND NOT security` | Exclude matching documents |

Search operates on PostgreSQL persisted positional postings and uses smoothed TF-IDF. If the query has malformed syntax, the API returns HTTP 400 with a useful message. If no authorized matching documents exist, it returns an empty result set.

## 7. Main API routes

| Method | Path | Function |
|---|---|---|
| `POST` | `/api/auth/register` | Student registration |
| `POST` | `/api/auth/login` | Sign in; receive JWT |
| `GET` | `/api/auth/me` | Inspect current session |
| `POST` | `/api/documents/upload` | Validated upload + durable processing job |
| `GET` | `/api/documents` | Access-filtered document library |
| `GET` | `/api/search?q=...` | Search with Boolean/phrase/TF-IDF |
| `GET` | `/api/documents/:id/preview` | Secure PDF inline / other format download |
| `GET` | `/api/documents/:id/download` | Secure original-file download |
| `GET` | `/api/events` | Authenticated SSE status stream |
| `GET` | `/api/admin/status` | Processing and worker metrics |
| `GET` | `/api/admin/jobs` | Persistent processing jobs and errors |
| `GET` | `/api/admin/audit` | Security and administrative audit trail |
| `POST` | `/api/admin/retry/:id` | Retry failed job or reindex READY document |
| `PATCH` | `/api/admin/documents/:id` | Edit metadata and access |
| `DELETE` | `/api/admin/documents/:id` | Remove document and index |

## 8. Checks and acceptance testing

From the project root with the Python environment activated:

```bash
bash scripts/check.sh
```

Core tests exercise Engine 1 PDF/DOCX/PPTX extraction (and DOC/PPT when LibreOffice is present), Engine 2 Boolean/phrase retrieval, Engine 3 transaction logic and one real PDF → query smoke test. `scripts/benchmark.mjs` measures search latency against your **running local server**, after you supply a valid token:

```bash
BENCH_TOKEN='YOUR_OWN_ACCESS_TOKEN' node scripts/benchmark.mjs 'machine OR search'
```

Avoid sharing tokens publicly or committing them. Run two-user permission tests and restart/reindex tests before claiming Gate-1 acceptance (see `docs/GATE1-TRACEABILITY.md`). **No p95 ≤ 2 s measurement or live database integration result is claimed by this ZIP.**

## 9. Known limitations / scope decisions

- **Live PostgreSQL integration and React production build were not run in the artifact-generation sandbox.** Install packages and run on your Mac; perform manual acceptance tests.
- Legacy `.doc`/`.ppt` depend on LibreOffice available as `soffice`; scanned PDFs without OCR are not searchable.
- The persistent PostgreSQL queue supports safe multi-instance job claims, but no deployment/orchestration configuration or distributed rate limiter is included. FR-12 horizontal scaling is a stretch requirement.
- Server computes snippets from stored bounded text extracts; not all contents of very long files appear in snippets.
- File signature/structure validation is included; **antivirus scanning, malware sandboxing, HTTPS deployment, backups and disaster recovery are not**. Educational prototype, not production-hardened.
- JWT expires after 15 minutes; the UI asks for login again when the token expires. No refresh token or password reset.
- Gate-1 workbook has some inconsistent actor labels and interchanged E2/E3 I/O rows. We follow its **engine summary**, requirement clusters and traceability matrix (see `docs/DESIGN-DECISIONS.md`).

**Do not overwrite the existing E4 repository.** This project uses its own `unidoc` schema. Port 5001 will conflict if the previous backend is already running; stop the other server or change `PORT` in `.env`.
# university-document-search

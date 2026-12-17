# Verification performed for this archive

Executed in the artifact-generation environment:

- `bash scripts/check.sh`: **17 Node.js tests passed**, **7 Python tests passed**, including actual PDF, DOCX, PPTX, legacy DOC/PPT (LibreOffice available), unsupported/corrupt-file handling and one real PDF → Engine 2 positional phrase search smoke check.
- `node --check` on every `.mjs` source passed (included in `scripts/check.sh`).
- PostgreSQL migrations were reviewed and included but **not run** against a live database here; no PostgreSQL server was available.
- React production build **not executed** because npm dependencies could not be installed in this sandbox. Must run `npm install && npm run build` locally in the frontend.
- Performance target `p95 <= 2s`, full role authorization matrix, DB restart persistence, multiworker overlap, audit event coverage and injected retry failure are **not proven** until you run the acceptance tests on your Mac.

Do not treat source code implementation alone as a tested acceptance criterion. See `docs/GATE1-TRACEABILITY.md`.

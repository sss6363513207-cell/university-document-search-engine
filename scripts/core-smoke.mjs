import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { searchIndex } from '../engines/engine-2-search-retrieval/src/search.mjs'

const folder = mkdtempSync(join(tmpdir(), 'unidoc-smoke-'))
try {
  const filename = join(folder, 'smoke.pdf')
  const worker = fileURLToPath(new URL('../engines/engine-1-document-processing/worker.py', import.meta.url))
  const source = 'from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); c.drawString(70,700,"machine learning search algorithm works"); c.save()'
  const makePdf = spawnSync(process.env.PYTHON_BIN || 'python3', ['-c', source, filename], { encoding: 'utf8' })
  assert.equal(makePdf.status, 0, makePdf.stderr)
  const result = spawnSync(process.env.PYTHON_BIN || 'python3', [worker, '--process', filename], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const processed = JSON.parse(result.stdout)
  const postings = Object.entries(processed.terms).map(([term, positions]) => ({ term, document_id: 1, frequency: positions.length, positions }))
  const results = searchIndex({ query: '"machine learning" AND search',
    documents: [{ id: 1, title: 'Sample', status: 'READY' }], postings })
  assert.deepEqual(results.results.map((d) => d.id), [1])
  console.log('E1 (real PDF) → E2 (positional phrase) smoke passed:', processed.document_length, 'tokens')
} finally { rmSync(folder, { recursive: true, force: true }) }

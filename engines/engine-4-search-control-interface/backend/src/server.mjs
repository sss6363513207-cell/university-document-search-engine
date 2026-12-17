import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, extname, basename } from 'node:path'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import multer from 'multer'
import { rateLimit } from 'express-rate-limit'
import { pool } from './database.mjs'
import { config } from './config.mjs'
import { authRouter, requireAuth } from './auth.mjs'
import { createIndexer, runWorker } from './indexer.mjs'
import { parseQuery, searchIndex, makeSnippet } from '../../../engine-2-search-retrieval/src/search.mjs'
import {
  getPostings, getVisibleDocument, getVisibleDocuments, audit, insertDocumentAndJob,
  enqueueExisting, validDocumentId,
} from '../../../engine-3-persistent-index/src/repository.mjs'

const app = express()
app.disable('x-powered-by')
app.use(helmet())
app.use(cors({ origin: config.frontendOrigin }))
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false }))
app.use(express.json({ limit: '40kb' }))
app.use('/api/auth', authRouter)
const indexer = createIndexer(pool)
const accessLevels = ['PUBLIC', 'UNIVERSITY', 'DEPARTMENT', 'RESTRICTED', 'PRIVATE']
const typeMap = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } })
const cleanFilename = (value) => basename(String(value).replaceAll('\\', '/')).replace(/[\x00-\x1F\x7F]/g, '').slice(0, 255)
const validDepartment = (id) => id == null || (Number.isSafeInteger(Number(id)) && Number(id) > 0)

async function requireAdmin(req, res, next) {
  if (req.user.role === 'ADMIN') return next()
  try { await audit(pool, { actorId: req.user.id, actorEmail: req.user.email, action: 'ADMIN_ACCESS', outcome: 'DENIED' }) }
  catch (error) { return next(error) }
  res.status(403).json({ success: false, message: 'Administrator role required' })
}

app.get('/api/health', async (_req, res, next) => {
  try {
    await pool.query('SELECT 1')
    res.json({ success: true, status: 'ok', engine1: 'worker subprocesses', engine2: 'positional search', engine3: 'postgresql', engine4: 'express' })
  } catch (error) { next(error) }
})
app.get('/api/documents', requireAuth, async (req, res, next) => {
  try {
    const documents = await getVisibleDocuments(pool, req.user)
    res.json({ success: true, count: documents.length, documents })
  } catch (error) { next(error) }
})

/** FR-01–04: independently preflight format, store file, commit document + one durable job. */
function auditFailedAdminAction(action) {
  return (req, res, next) => {
    if (req.user?.role === 'ADMIN') res.once('finish', () => {
      if (res.statusCode >= 400) void audit(pool, {
        actorId: req.user.id, actorEmail: req.user.email, action,
        outcome: res.statusCode === 403 ? 'DENIED' : 'FAILURE',
        details: `HTTP ${res.statusCode}`,
      }).catch((error) => console.error('Audit logging failed:', error.message))
    })
    next()
  }
}

app.post('/api/documents/upload', requireAuth, auditFailedAdminAction('UPLOAD'), upload.single('document'), async (req, res, next) => {
  let location = null
  let committed = false
  try {
    const file = req.file
    const title = typeof req.body.title === 'string' ? req.body.title.trim() : ''
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : ''
    const accessLevel = String(req.body.accessLevel || 'UNIVERSITY').toUpperCase()
    const rawDepartment = req.body.departmentId
    const departmentId = rawDepartment === undefined || rawDepartment === '' ? req.user.department_id : Number(rawDepartment)
    const original = cleanFilename(file?.originalname ?? '')
    const extension = extname(original).toLowerCase()
    if (!file || !file.size || !typeMap[extension]) return res.status(400).json({ success: false, message: 'Supported file types: PDF, DOC, DOCX, PPT, PPTX (10 MB maximum)' })
    if (!title || title.length > 200 || description.length > 2000) return res.status(400).json({ success: false, message: 'Title must be 1–200 characters; description must not exceed 2000' })
    if (!accessLevels.includes(accessLevel)) return res.status(400).json({ success: false, message: 'Invalid access level' })
    if (!validDepartment(departmentId) || (accessLevel === 'DEPARTMENT' && departmentId == null)) return res.status(400).json({ success: false, message: 'A valid department is required for department-only documents' })
    if (req.user.role !== 'ADMIN' && departmentId != null && String(departmentId) !== String(req.user.department_id)) {
      return res.status(403).json({ success: false, message: 'Cannot upload for another department' })
    }
    const filename = randomUUID() + extension
    location = join(config.uploadDir, filename)
    await writeFile(location, file.buffer, { flag: 'wx', mode: 0o600 })
    try { await runWorker(location, '--validate') }
    catch (error) { return res.status(error.retryable ? 503 : 400).json({ success: false, message: `File rejected: ${error.message}` }) }
    const document = await insertDocumentAndJob(pool, [title, description, original, filename,
      typeMap[extension], file.size, req.user.id, departmentId, accessLevel], req.user)
    committed = true
    indexer.wake()
    res.status(202).json({ success: true, message: 'File accepted and queued for background processing', document })
  } catch (error) {
    if (error.code === '23503') return res.status(400).json({ success: false, message: 'Department does not exist' })
    next(error)
  } finally { if (location && !committed) await unlink(location).catch(() => {}) }
})

/** Before every file response, retrieve document through the same SQL access policy. */
async function deliverDocument(req, res, next, download) {
  try {
    if (!validDocumentId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid document ID' })
    const document = await getVisibleDocument(pool, req.user, Number(req.params.id))
    if (!document) return res.status(404).json({ success: false, message: 'Document not found' })
    const suffix = extname(document.stored_filename).toLowerCase()
    if (!typeMap[suffix] || !/^[a-f0-9-]{36}\.(pdf|doc|docx|ppt|pptx)$/.test(document.stored_filename)) return res.status(500).json({ success: false, message: 'Invalid stored filename' })
    res.set('Content-Type', typeMap[suffix])
    res.set('X-Content-Type-Options', 'nosniff')
    const mode = download || suffix !== '.pdf' ? 'attachment' : 'inline'
    res.set('Content-Disposition', `${mode}; filename="document-${document.id}${suffix}"`)
    res.sendFile(document.stored_filename, { root: config.uploadDir }, (error) => { if (error) next(error) })
  } catch (error) { next(error) }
}
app.get('/api/documents/:id/preview', requireAuth, (req, res, next) => deliverDocument(req, res, next, false))
app.get('/api/documents/:id/download', requireAuth, (req, res, next) => deliverDocument(req, res, next, true))

/** FR-07–09: authorize candidate documents *before* evaluating Boolean or phrase terms. */
app.get('/api/search', requireAuth, async (req, res, next) => {
  try {
    if (typeof req.query.q !== 'string') return res.status(400).json({ success: false, message: 'Search query required' })
    let parsed
    try { parsed = parseQuery(req.query.q) }
    catch (error) { return res.status(400).json({ success: false, message: error.message }) }
    if (parsed.terms.length > 20) return res.status(400).json({ success: false, message: 'Maximum 20 unique query terms' })
    const documents = await getVisibleDocuments(pool, req.user, true)
    const postings = await getPostings(pool, parsed.terms, documents.map((doc) => doc.id))
    const result = searchIndex({ query: req.query.q, documents, postings, limit: req.query.limit })
    const ids = result.results.map((d) => d.id)
    let excerpts = new Map()
    if (ids.length) {
      const rows = await pool.query('SELECT document_id, extracted_text FROM unidoc.document_contents WHERE document_id = ANY($1::bigint[])', [ids])
      excerpts = new Map(rows.rows.map((row) => [String(row.document_id), row.extracted_text]))
    }
    res.json({ success: true, query: req.query.q, count: result.count,
      results: result.results.map((doc) => ({ ...doc, snippet: makeSnippet(excerpts.get(String(doc.id)), parsed.terms) })), terms: parsed.terms })
  } catch (error) { next(error) }
})

/** Server-Sent Events (authenticated via fetch streaming Authorization header). */
app.get('/api/events', requireAuth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  res.flushHeaders()
  let closed = false
  let busy = false
  const send = async () => {
    if (closed || busy) return
    busy = true
    try {
      const currentUser = await pool.query('SELECT id,full_name,email,role,department_id FROM unidoc.users WHERE id=$1', [req.user.id])
      if (!currentUser.rowCount) { res.end(); return }
      const rows = await getVisibleDocuments(pool, currentUser.rows[0])
      if (!closed) res.write(`event: statuses\ndata: ${JSON.stringify(rows.map((d) => ({ id: d.id, status: d.status, error: d.status === 'FAILED' ? d.processing_error : null })))}\n\n`)
    } catch { if (!closed) res.write('event: error\ndata: {"message":"Status temporarily unavailable"}\n\n') }
    finally { busy = false }
  }
  res.write(': connected\n\n')
  void send()
  const ticker = setInterval(() => { void send() }, 3500)
  // Keep a bounded authenticated stream; the next normal API request rechecks JWT expiry.
  const expiry = setTimeout(() => res.end(), 15 * 60 * 1000)
  res.on('close', () => { closed = true; clearInterval(ticker); clearTimeout(expiry) })
})

app.get('/api/admin/status', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const doc = await pool.query('SELECT status, COUNT(*)::int AS count FROM unidoc.documents GROUP BY status')
    const jobs = await pool.query('SELECT state, COUNT(*)::int AS count FROM unidoc.processing_jobs GROUP BY state')
    const waiting = jobs.rows.filter((r) => ['QUEUED','RETRY_WAIT'].includes(r.state)).reduce((sum, r) => sum + r.count, 0)
    res.json({ success: true, documents: doc.rows, jobs: jobs.rows, workers: { ...indexer.status(), waiting } })
  } catch (error) { next(error) }
})
app.get('/api/admin/jobs', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const result = await pool.query(`SELECT j.id,j.document_id,d.title,j.state,j.attempts,j.last_error,
      j.created_at,j.updated_at FROM unidoc.processing_jobs j
      JOIN unidoc.documents d ON d.id=j.document_id ORDER BY j.updated_at DESC LIMIT 100`)
    res.json({ success: true, jobs: result.rows })
  } catch (error) { next(error) }
})
app.get('/api/admin/audit', requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const result = await pool.query(`SELECT id, actor_email, action, outcome, document_id, details, created_at
      FROM unidoc.audit_events ORDER BY id DESC LIMIT 100`)
    res.json({ success: true, events: result.rows })
  } catch (error) { next(error) }
})
app.post('/api/admin/retry/:id', requireAuth, requireAdmin, auditFailedAdminAction('REINDEX'), async (req, res, next) => {
  try {
    if (!validDocumentId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid document ID' })
    const id = Number(req.params.id)
    const state = await enqueueExisting(pool, id)
    if (state === 'missing') return res.status(404).json({ success: false, message: 'Document not found' })
    if (state === 'busy') return res.status(409).json({ success: false, message: 'Document already queued' })
    await audit(pool, { actorId: req.user.id, actorEmail: req.user.email, action: 'REINDEX', outcome: 'SUCCESS', documentId: id })
    indexer.wake()
    res.status(202).json({ success: true, message: 'Document queued for reprocessing' })
  } catch (error) { next(error) }
})

/** FR-10: atomic metadata update with audit; no partial changes on FK errors. */
app.patch('/api/admin/documents/:id', requireAuth, requireAdmin, auditFailedAdminAction('DOCUMENT_UPDATE'), async (req, res, next) => {
  if (!validDocumentId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid document ID' })
  const id = Number(req.params.id)
  const client = await pool.connect().catch(next)
  if (!client) return
  try {
    await client.query('BEGIN')
    const existing = await client.query('SELECT * FROM unidoc.documents WHERE id=$1 FOR UPDATE', [id])
    if (!existing.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, message: 'Document not found' }) }
    const doc = existing.rows[0]
    const title = req.body?.title === undefined ? doc.title : req.body.title
    const description = req.body?.description === undefined ? doc.description : req.body.description
    const access = req.body?.accessLevel === undefined ? doc.access_level : req.body.accessLevel
    const department = req.body?.departmentId === undefined ? doc.department_id : req.body.departmentId
    if (typeof title !== 'string' || !title.trim() || title.length > 200 ||
      typeof description !== 'string' || description.length > 2000 || !accessLevels.includes(access) ||
      !validDepartment(department) || (access === 'DEPARTMENT' && department == null)) {
      await client.query('ROLLBACK')
      return res.status(400).json({ success: false, message: 'Invalid metadata or access level' })
    }
    const result = await client.query(`UPDATE unidoc.documents SET title=$2,description=$3,access_level=$4,department_id=$5
      WHERE id=$1 RETURNING id,title,description,access_level,department_id`, [id, title.trim(), description, access, department])
    await audit(client, { actorId: req.user.id, actorEmail: req.user.email, action: 'DOCUMENT_UPDATE', outcome: 'SUCCESS', documentId: id })
    await client.query('COMMIT')
    res.json({ success: true, document: result.rows[0] })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (error.code === '23503') return res.status(400).json({ success: false, message: 'Department does not exist' })
    next(error)
  } finally { client.release() }
})
app.delete('/api/admin/documents/:id', requireAuth, requireAdmin, auditFailedAdminAction('DOCUMENT_DELETE'), async (req, res, next) => {
  if (!validDocumentId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid document ID' })
  const id = Number(req.params.id)
  const client = await pool.connect().catch(next)
  if (!client) return
  let filename = null
  try {
    await client.query('BEGIN')
    const result = await client.query('SELECT stored_filename FROM unidoc.documents WHERE id=$1 FOR UPDATE', [id])
    if (!result.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ success: false, message: 'Document not found' }) }
    filename = result.rows[0].stored_filename
    const jobs = await client.query('SELECT state FROM unidoc.processing_jobs WHERE document_id=$1', [id])
    if (jobs.rows.some((j) => ['RUNNING','QUEUED','RETRY_WAIT'].includes(j.state))) {
      await client.query('ROLLBACK'); return res.status(409).json({ success: false, message: 'Document has an active processing job; delete when READY or FAILED' })
    }
    await audit(client, { actorId: req.user.id, actorEmail: req.user.email, action: 'DOCUMENT_DELETE', outcome: 'SUCCESS', documentId: id, details: `Deleted document ${id}` })
    await client.query('DELETE FROM unidoc.documents WHERE id=$1', [id])
    await client.query('COMMIT')
    await unlink(join(config.uploadDir, basename(filename))).catch((error) => { if (error.code !== 'ENOENT') console.error('Orphan file requires cleanup:', filename, error.message) })
    res.json({ success: true, message: 'Document deleted' })
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); next(error) }
  finally { client.release() }
})

app.use((error, _req, res, _next) => {
  console.error('API error:', error)
  if (res.headersSent) return
  if (error instanceof multer.MulterError) return res.status(400).json({ success: false, message: error.code === 'LIMIT_FILE_SIZE' ? 'File must be 10 MB or smaller' : error.message })
  res.status(500).json({ success: false, message: 'Internal server error' })
})

await mkdir(config.uploadDir, { recursive: true, mode: 0o700 })
await pool.query('SELECT 1')
await indexer.start()
app.listen(config.port, () => console.log(`Engine 4 API on http://localhost:${config.port}`))

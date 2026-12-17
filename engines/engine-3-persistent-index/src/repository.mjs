/** Engine 3: persistent data, access predicates, durable job queue and atomic indexing. */
export function permissionCondition(alias = 'd', offset = 1) {
  return `(
    $${offset}::text = 'ADMIN'
    OR ${alias}.access_level IN ('PUBLIC', 'UNIVERSITY')
    OR (${alias}.access_level = 'DEPARTMENT' AND ${alias}.department_id = $${offset + 1}::bigint)
    OR (${alias}.access_level IN ('RESTRICTED', 'PRIVATE') AND ${alias}.uploaded_by = $${offset + 2}::bigint)
  )`
}
const permissions = (user) => [user.role, user.department_id ?? null, user.id]
export const validDocumentId = (id) => Number.isSafeInteger(Number(id)) && Number(id) > 0

export async function getVisibleDocuments(pool, user, onlyReady = false) {
  const result = await pool.query(`
    SELECT d.id, d.title, d.description, d.original_filename, d.mime_type,
      d.file_size_bytes, d.department_id, d.access_level, d.status, d.processing_error, d.created_at,
      d.uploaded_by, s.token_count
    FROM unidoc.documents d
    LEFT JOIN unidoc.document_statistics s ON s.document_id = d.id
    WHERE ${permissionCondition()} ${onlyReady ? "AND d.status = 'READY'" : ''}
    ORDER BY d.created_at DESC`, permissions(user))
  return result.rows
}

export async function getVisibleDocument(pool, user, id) {
  const result = await pool.query(`SELECT d.* FROM unidoc.documents d
    WHERE d.id = $1 AND ${permissionCondition('d', 2)}`,
  [id, ...permissions(user)])
  return result.rows[0] ?? null
}

export async function getPostings(pool, words, documentIds) {
  if (!words.length || !documentIds.length) return []
  const result = await pool.query(`SELECT term, document_id, frequency, positions
    FROM unidoc.postings WHERE term = ANY($1::text[]) AND document_id = ANY($2::bigint[])`,
  [words, documentIds])
  return result.rows
}

export async function audit(pool, { actorId = null, actorEmail = null, action, outcome, documentId = null, details = null }) {
  await pool.query(`INSERT INTO unidoc.audit_events(actor_id, actor_email, action, outcome, document_id, details)
    VALUES ($1,$2,$3,$4,$5,$6)`, [actorId, actorEmail, action, outcome, documentId, details?.slice(0, 500) ?? null])
}

/** Document row and its only job are created together (FR-04). */
export async function insertDocumentAndJob(pool, values, actor) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(`INSERT INTO unidoc.documents
      (title, description, original_filename, stored_filename, mime_type, file_size_bytes, uploaded_by, department_id, access_level)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, status`, values)
    const doc = result.rows[0]
    await client.query('INSERT INTO unidoc.processing_jobs(document_id) VALUES ($1)', [doc.id])
    if (actor) await audit(client, { actorId: actor.id, actorEmail: actor.email, action: 'UPLOAD', outcome: 'SUCCESS', documentId: doc.id })
    await client.query('COMMIT')
    return doc
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

/** Atomic, database-shared claim; multiple API processes cannot claim same job. */
export async function claimJob(pool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(`
      UPDATE unidoc.processing_jobs j
      SET state='RUNNING', attempts=j.attempts+1, claimed_at=NOW(), updated_at=NOW()
      WHERE j.id = (
        SELECT id FROM unidoc.processing_jobs
        WHERE state IN ('QUEUED','RETRY_WAIT') AND next_attempt_at<=NOW()
        ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING j.id, j.document_id, j.attempts`)
    const job = result.rows[0]
    if (job) {
      const doc = await client.query("UPDATE unidoc.documents SET status='PROCESSING', processing_error=NULL WHERE id=$1 RETURNING stored_filename", [job.document_id])
      job.stored_filename = doc.rows[0].stored_filename
    }
    await client.query('COMMIT')
    return job || null
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

/** Restart recovery: reclaim only workers whose lease timed out. */
export async function reclaimStaleJobs(pool) {
  const result = await pool.query(`
    WITH abandoned AS (
      UPDATE unidoc.processing_jobs SET state='QUEUED', next_attempt_at=NOW(), claimed_at=NULL, updated_at=NOW()
      WHERE state='RUNNING' AND claimed_at < NOW() - INTERVAL '150 seconds'
      RETURNING document_id
    ) UPDATE unidoc.documents d SET status='PENDING'
      WHERE d.id IN (SELECT document_id FROM abandoned) RETURNING d.id`)
  return result.rowCount
}

/** E3: exactly one current posting record per (term, document), transactionally replaced. */
export async function persistIndex(pool, documentId, processed) {
  const { terms, document_length: length, extracted_text: text = '' } = processed
  if (!terms || !Number.isSafeInteger(length) || length <= 0 || typeof text !== 'string') throw new Error('Invalid worker output')
  const entries = Object.entries(terms)
  if (!entries.length || entries.length > 200_000) throw new Error('No indexable terms or too many unique terms')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM unidoc.postings WHERE document_id = $1', [documentId])
    const CHUNK = 120
    for (let start = 0; start < entries.length; start += CHUNK) {
      const batch = entries.slice(start, start + CHUNK)
      await client.query(`INSERT INTO unidoc.terms(term) VALUES ${batch.map((_, i) => `($${i + 1})`).join(',')}
        ON CONFLICT DO NOTHING`, batch.map(([word]) => word))
      const args = []
      const valueList = batch.map(([term, positions], i) => {
        if (!Array.isArray(positions) || !positions.length || !positions.every((p) => Number.isSafeInteger(p) && p >= 0 && p < length)) throw new Error('Invalid worker positions')
        const n = i * 4
        args.push(term, documentId, positions.length, positions)
        return `($${n + 1},$${n + 2},$${n + 3},$${n + 4}::integer[])`
      })
      await client.query(`INSERT INTO unidoc.postings(term,document_id,frequency,positions)
        VALUES ${valueList.join(',')} ON CONFLICT (term,document_id)
        DO UPDATE SET frequency=EXCLUDED.frequency,positions=EXCLUDED.positions`, args)
    }
    await client.query(`INSERT INTO unidoc.document_statistics(document_id,token_count,indexed_at)
      VALUES ($1,$2,NOW()) ON CONFLICT(document_id)
      DO UPDATE SET token_count=EXCLUDED.token_count,indexed_at=NOW()`, [documentId, length])
    await client.query(`INSERT INTO unidoc.document_contents(document_id,extracted_text,updated_at)
      VALUES ($1,$2,NOW()) ON CONFLICT(document_id)
      DO UPDATE SET extracted_text=EXCLUDED.extracted_text,updated_at=NOW()`, [documentId, text.slice(0, 250_000)])
    await client.query("UPDATE unidoc.documents SET status='READY', processing_error=NULL WHERE id=$1", [documentId])
    await client.query("UPDATE unidoc.processing_jobs SET state='SUCCEEDED',last_error=NULL,updated_at=NOW() WHERE document_id=$1", [documentId])
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

/** Store every failure and decide retryability; eventual FAILED status remains visible. */
export async function markJobFailure(pool, job, errorMessage, retryable, maxAttempts = 3) {
  const client = await pool.connect()
  const retry = retryable && Number(job.attempts) < maxAttempts
  const state = retry ? 'RETRY_WAIT' : 'FAILED'
  const documentState = retry ? 'PENDING' : 'FAILED'
  try {
    await client.query('BEGIN')
    await client.query(`INSERT INTO unidoc.job_failures(job_id, attempt, error_message, retryable)
      VALUES($1,$2,$3,$4)`, [job.id, job.attempts, String(errorMessage).slice(0, 500), retryable])
    await client.query(`UPDATE unidoc.processing_jobs SET state=$1,last_error=$2,claimed_at=NULL,
      next_attempt_at=NOW()+($3::integer * INTERVAL '1 second'),updated_at=NOW() WHERE id=$4`,
      [state, String(errorMessage).slice(0, 500), retry ? 2 ** Number(job.attempts) : 0, job.id])
    await client.query('UPDATE unidoc.documents SET status=$1,processing_error=$2 WHERE id=$3',
      [documentState, String(errorMessage).slice(0, 500), job.document_id])
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

/** UI/admin retry/reindex: one durable job per document, reset after terminal state. */
export async function enqueueExisting(pool, documentId) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query('SELECT status FROM unidoc.documents WHERE id=$1 FOR UPDATE', [documentId])
    if (!lock.rows.length) { await client.query('ROLLBACK'); return 'missing' }
    const job = await client.query('SELECT state FROM unidoc.processing_jobs WHERE document_id=$1 FOR UPDATE', [documentId])
    if (job.rows[0] && ['RUNNING','QUEUED','RETRY_WAIT'].includes(job.rows[0].state)) {
      await client.query('ROLLBACK'); return 'busy'
    }
    await client.query(`INSERT INTO unidoc.processing_jobs(document_id,state,attempts,next_attempt_at,claimed_at,last_error,updated_at)
      VALUES($1,'QUEUED',0,NOW(),NULL,NULL,NOW()) ON CONFLICT (document_id)
      DO UPDATE SET state='QUEUED',attempts=0,next_attempt_at=NOW(),claimed_at=NULL,last_error=NULL,updated_at=NOW()`, [documentId])
    await client.query("UPDATE unidoc.documents SET status='PENDING',processing_error=NULL WHERE id=$1", [documentId])
    await client.query('COMMIT')
    return 'queued'
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

export async function updateDocumentMetadata(pool, id, { title, description, accessLevel, departmentId }) {
  const result = await pool.query(`UPDATE unidoc.documents SET title=$2, description=$3, access_level=$4,
    department_id=$5 WHERE id=$1 RETURNING id,title,description,access_level,department_id`,
  [id, title, description, accessLevel, departmentId])
  return result.rows[0] ?? null
}

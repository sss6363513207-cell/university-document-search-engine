import test from 'node:test'
import assert from 'node:assert/strict'
import { permissionCondition, persistIndex } from '../src/repository.mjs'

test('role policy covers all access classes including PRIVATE', () => {
  const sql = permissionCondition()
  assert.match(sql, /ADMIN/)
  assert.match(sql, /DEPARTMENT/)
  assert.match(sql, /RESTRICTED', 'PRIVATE/)
})

test('index replacement uses one transaction and becomes READY only at commit', async () => {
  const queries = []
  const client = { query: async (sql) => { queries.push(sql); return { rows: [] } }, release() {} }
  const pool = { connect: async () => client }
  await persistIndex(pool, 12, { document_length: 4, terms: { machine: [0, 2], learning: [1, 3] } })
  assert.equal(queries.at(0), 'BEGIN')
  assert.equal(queries.at(-1), 'COMMIT')
  assert.ok(queries.some((query) => query.includes('document_statistics')))
  assert.ok(queries.some((query) => /status\s*=\s*'READY'/.test(query)))
})

test('failed index writes roll back', async () => {
  const queries = []
  const client = { query: async (sql) => { queries.push(sql); return { rows: [] } }, release() {} }
  const pool = { connect: async () => client }
  await assert.rejects(() => persistIndex(pool, 12, { document_length: 2, terms: { broken: [99] } }))
  assert.equal(queries.at(-1), 'ROLLBACK')
})

test('document and one processing job are committed together', async () => {
  const { insertDocumentAndJob } = await import('../src/repository.mjs')
  const calls = []
  const client = { query: async (sql) => {
    calls.push(sql)
    return { rows: [{ id: 88, status: 'PENDING' }], rowCount: 1 }
  }, release() {} }
  const pool = { connect: async () => client }
  const result = await insertDocumentAndJob(pool, ['title','desc','source.pdf','stored.pdf','application/pdf',10,1,null,'UNIVERSITY'], null)
  assert.equal(result.id, 88)
  assert.equal(calls[0], 'BEGIN')
  assert.equal(calls.at(-1), 'COMMIT')
  assert.equal(calls.filter((s) => s.includes('INSERT INTO unidoc.processing_jobs')).length, 1)
})

test('failed processing logs event and marks job FAILED when nonretryable', async () => {
  const { markJobFailure } = await import('../src/repository.mjs')
  const calls = []
  const client = { query: async (sql, args) => { calls.push({ sql, args }); return { rows: [] } }, release() {} }
  await markJobFailure({ connect: async () => client }, { id: 5, document_id: 10, attempts: 1 }, 'Corrupt PDF', false)
  assert.equal(calls.at(0).sql, 'BEGIN')
  assert.equal(calls.at(-1).sql, 'COMMIT')
  assert.ok(calls.some((c) => c.sql.includes('unidoc.job_failures')))
  assert.ok(calls.some((c) => c.args?.[0] === 'FAILED'))
})

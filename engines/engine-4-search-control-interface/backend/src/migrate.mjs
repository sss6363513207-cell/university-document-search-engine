import { readFile } from 'node:fs/promises'
import { pool } from './database.mjs'
const files = [
  '../../../engine-3-persistent-index/migrations/001_init.sql',
  '../../../engine-3-persistent-index/migrations/002_gate1_jobs_and_audit.sql',
]
try {
  for (const name of files) {
    const sql = await readFile(new URL(name, import.meta.url), 'utf8')
    await pool.query(sql)
    console.log('Applied', name.split('/').at(-1))
  }
  console.log('Engine 3 database initialized: university_search / unidoc')
} catch (error) { console.error('Migration failed:', error.message); process.exitCode = 1 }
finally { await pool.end() }

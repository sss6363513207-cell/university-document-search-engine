import { pool } from './database.mjs'
const email = process.env.TARGET_EMAIL?.trim().toLowerCase()
const role = process.env.TARGET_ROLE
try {
  if (!email || !['STUDENT', 'FACULTY'].includes(role)) throw new Error('Set TARGET_EMAIL and TARGET_ROLE=STUDENT or FACULTY')
  const result = await pool.query('UPDATE unidoc.users SET role = $1 WHERE email = $2 RETURNING email, role', [role, email])
  if (!result.rowCount) throw new Error('No user with that email')
  console.log(result.rows[0])
} catch (error) { console.error(error.message); process.exitCode = 1 }
finally { await pool.end() }

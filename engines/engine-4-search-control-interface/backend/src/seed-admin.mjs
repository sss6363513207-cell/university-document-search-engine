import argon2 from 'argon2'
import { pool } from './database.mjs'
const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FULL_NAME } = process.env
try {
  if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
    throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ chars) in the environment before seeding')
  }
  const hashed = await argon2.hash(ADMIN_PASSWORD)
  const result = await pool.query(`INSERT INTO unidoc.users (full_name, email, password_hash, role)
    VALUES ($1, $2, $3, 'ADMIN') ON CONFLICT (email) DO NOTHING RETURNING id`,
  [ADMIN_FULL_NAME || 'Administrator', ADMIN_EMAIL.trim().toLowerCase(), hashed])
  if (!result.rowCount) throw new Error('User with this email already exists; refusing to overwrite credentials')
  console.log('Admin account created:', ADMIN_EMAIL)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally { await pool.end() }

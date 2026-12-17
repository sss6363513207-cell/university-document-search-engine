import argon2 from 'argon2'
import jwt from 'jsonwebtoken'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { pool } from './database.mjs'
import { config } from './config.mjs'
import { audit } from '../../../engine-3-persistent-index/src/repository.mjs'

const JWT_OPTIONS = { issuer: 'unidoc-search', audience: 'unidoc-client', expiresIn: '15m' }
const columns = 'id, full_name, email, role, department_id'
export const authRouter = Router()

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || ''
    if (!header.startsWith('Bearer ')) return res.status(401).json({ success: false, message: 'Login required' })
    const payload = jwt.verify(header.slice(7), config.jwtSecret, { issuer: JWT_OPTIONS.issuer, audience: JWT_OPTIONS.audience })
    const id = Number(payload.sub)
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(401).json({ success: false, message: 'Invalid session' })
    const result = await pool.query(`SELECT ${columns} FROM unidoc.users WHERE id=$1`, [id])
    if (!result.rowCount) return res.status(401).json({ success: false, message: 'User not found' })
    req.user = result.rows[0]
    next()
  } catch (error) {
    if (['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name)) return res.status(401).json({ success: false, message: 'Session expired or invalid' })
    next(error)
  }
}
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false })
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

authRouter.post('/register', authLimit, async (req, res, next) => {
  try {
    const { fullName, email, password } = req.body || {}
    if (typeof fullName !== 'string' || fullName.trim().length < 2 || fullName.length > 100 ||
      typeof email !== 'string' || !emailPattern.test(email) || email.length > 254 ||
      typeof password !== 'string' || password.length < 12 || password.length > 256) {
      return res.status(400).json({ success: false, message: 'Provide name, valid email and a password of 12–256 characters' })
    }
    const normalizedEmail = email.trim().toLowerCase()
    const hash = await argon2.hash(password)
    const result = await pool.query(`INSERT INTO unidoc.users(full_name,email,password_hash,role)
      VALUES($1,$2,$3,'STUDENT') ON CONFLICT(email) DO NOTHING RETURNING ${columns}`,
    [fullName.trim(), normalizedEmail, hash])
    if (!result.rowCount) return res.status(409).json({ success: false, message: 'Email already registered' })
    await audit(pool, { actorId: result.rows[0].id, actorEmail: normalizedEmail, action: 'REGISTER', outcome: 'SUCCESS' })
    res.status(201).json({ success: true, user: result.rows[0] })
  } catch (error) { next(error) }
})

authRouter.post('/login', authLimit, async (req, res, next) => {
  try {
    const { email, password } = req.body || {}
    if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254) {
      return res.status(400).json({ success: false, message: 'Email and password required' })
    }
    const normalizedEmail = email.trim().toLowerCase()
    const result = await pool.query('SELECT * FROM unidoc.users WHERE email=$1', [normalizedEmail])
    const found = result.rows[0]
    const valid = found && await argon2.verify(found.password_hash, password)
    if (!valid) {
      await audit(pool, { actorEmail: normalizedEmail, action: 'LOGIN', outcome: 'DENIED', details: 'Invalid credentials' })
      return res.status(401).json({ success: false, message: 'Invalid email or password' })
    }
    const accessToken = jwt.sign({}, config.jwtSecret, { ...JWT_OPTIONS, subject: String(found.id) })
    const user = { id: found.id, full_name: found.full_name, email: found.email, role: found.role, department_id: found.department_id }
    await audit(pool, { actorId: found.id, actorEmail: found.email, action: 'LOGIN', outcome: 'SUCCESS' })
    res.json({ success: true, data: { accessToken, user } })
  } catch (error) { next(error) }
})
authRouter.get('/me', requireAuth, (req, res) => res.json({ success: true, user: req.user }))

import 'dotenv/config'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const config = {
  port: Number(process.env.PORT || 5001),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  pythonBin: process.env.PYTHON_BIN || 'python3',
  concurrency: Math.max(1, Math.min(4, Number(process.env.WORKER_CONCURRENCY) || 2)),
  uploadDir: resolve(fileURLToPath(new URL('../data/uploads/', import.meta.url))),
  workerFile: fileURLToPath(new URL('../../../engine-1-document-processing/worker.py', import.meta.url)),
}
if (!config.databaseUrl) throw new Error('Set DATABASE_URL in backend/.env')
if (!config.jwtSecret || config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters')

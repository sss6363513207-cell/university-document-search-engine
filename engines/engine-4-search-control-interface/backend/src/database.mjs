import pg from 'pg'
import { config } from './config.mjs'
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 })

import pg from 'pg'
import { config } from '../config.js'
import { log } from '../observability/logger.js'

const { Pool } = pg

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: Number(process.env.DB_POOL_SIZE || 10),
  // Fail fast instead of hanging a worker/API request forever when
  // the database is unreachable; callers retry with backoff.
  connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10_000),
  idleTimeoutMillis: 30_000,
  keepAlive: true,
  ...(process.env.PGSSLMODE === 'require' ? { ssl: { rejectUnauthorized: true } } : {}),
})

pool.on('error', (error) => {
  log('error', 'database.pool.error', {
    error: { name: error.name || 'Error', message: error.message || 'Unexpected pool error.' },
  })
})

import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { config } from './config.mjs'
import { claimJob, markJobFailure, persistIndex, reclaimStaleJobs } from '../../../engine-3-persistent-index/src/repository.mjs'

/** E1 parent process <-> child IPC. Each spawned Python child sends one JSON message on stdout. */
export function runWorker(filename, action = '--process') {
  return new Promise((resolve, reject) => {
    const subprocess = spawn(config.pythonBin, [config.workerFile, action, filename], { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let finished = false
    const done = (error, result) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      error ? reject(error) : resolve(result)
    }
    const timeout = setTimeout(() => {
      subprocess.kill('SIGKILL')
      done(Object.assign(new Error('Worker timed out'), { retryable: true }))
    }, action === '--validate' ? 45_000 : 90_000)
    subprocess.stdout.on('data', (buffer) => {
      stdout += buffer.toString('utf8')
      if (stdout.length > 32 * 1024 * 1024) {
        subprocess.kill('SIGKILL')
        done(new Error('Worker output exceeds safety limit'))
      }
    })
    subprocess.stderr.on('data', (buffer) => { stderr = (stderr + buffer.toString('utf8')).slice(-1500) })
    subprocess.on('error', (error) => done(Object.assign(error, { retryable: true })))
    subprocess.on('close', (code) => {
      if (code !== 0) return done(new Error(stderr.trim() || `Worker exited ${code}`))
      try { done(null, JSON.parse(stdout)) } catch { done(new Error('Invalid worker result')) }
    })
  })
}

/** Shared PostgreSQL job claims; bounded count of independent OS worker processes. */
export function createIndexer(pool) {
  let active = 0
  let timer = null
  let checking = false
  let lastError = null
  async function processJob(job) {
    try {
      const processed = await runWorker(join(config.uploadDir, job.stored_filename))
      await persistIndex(pool, job.document_id, processed)
      console.info(`Indexed ${job.document_id}: ${processed.document_length} tokens`)
    } catch (error) {
      lastError = error.message
      console.error(`Job ${job.id} attempt ${job.attempts} failed: ${error.message}`)
      try { await markJobFailure(pool, job, error.message, Boolean(error.retryable)) }
      catch (secondary) { console.error('Unable to persist failure:', secondary.message) }
    } finally {
      active--
      void pump()
    }
  }
  async function pump() {
    if (checking) return
    checking = true
    try {
      while (active < config.concurrency) {
        const job = await claimJob(pool)
        if (!job) break
        active++
        void processJob(job)
      }
    } catch (error) { lastError = error.message; console.error('Queue polling failed:', error.message) }
    finally { checking = false }
  }
  async function start() {
    // Recovery also runs periodically in case of externally terminated child processes.
    await reclaimStaleJobs(pool)
    timer = setInterval(() => { void reclaimStaleJobs(pool).catch(console.error); void pump() }, 5000)
    timer.unref?.()
    void pump()
  }
  const status = () => ({ active, concurrency: config.concurrency, lastError })
  return { start, wake: () => { void pump() }, status, stop: () => clearInterval(timer) }
}

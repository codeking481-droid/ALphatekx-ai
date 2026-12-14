import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const scriptsDir = new URL('../../scripts/', import.meta.url).pathname

async function dryRun(script, args = [], env = {}) {
  const { stdout } = await execFileAsync('bash', [path.join(scriptsDir, script), '--dry-run', ...args], {
    env: { ...process.env, ...env },
  })
  return stdout
}

test('backup --dry-run plans pg_dump, uploads tar, verification and retention without executing', async () => {
  const backupDir = await mkdtemp(path.join(os.tmpdir(), 'biz-backup-dry-'))
  const output = await dryRun('backup.sh', [], {
    BACKUP_DIR: backupDir,
    UPLOAD_DIR: '/var/lib/alphatekx/uploads',
    DATABASE_URL: 'postgres://should-never-be-printed',
    RETENTION_DAYS: '14',
  })
  assert.match(output, /DRY-RUN: pg_dump --format=custom/)
  assert.match(output, /uploads\.tar\.gz/)
  assert.match(output, /pg_restore --list/)
  assert.match(output, /find .* -mtime \+14/)
  assert.doesNotMatch(output, /should-never-be-printed/)
  assert.deepEqual(await readdir(backupDir), [], 'dry-run must not create backup files')
})

test('rollback --dry-run plans restore, previous-release switch and restart without executing', async () => {
  const output = await dryRun('rollback.sh', ['--backup', '/var/backups/alphatekx/20261214T000000Z', '--previous-release'], {
    DATABASE_URL: 'postgres://should-never-be-printed',
  })
  assert.match(output, /DRY-RUN: pm2 stop/)
  assert.match(output, /DRY-RUN: pg_restore --clean --if-exists/)
  assert.match(output, /uploads\.tar\.gz/)
  assert.match(output, /ln -sfn/)
  assert.match(output, /DRY-RUN: pm2 restart/)
  assert.match(output, /127\.0\.0\.1:3001\/api\/health/)
  assert.doesNotMatch(output, /should-never-be-printed/)
})

test('certbot check --dry-run plans certificate/timer checks and a simulated renewal', async () => {
  const output = await dryRun('certbot-renewal-check.sh')
  assert.match(output, /DRY-RUN: certbot certificates/)
  assert.match(output, /systemctl list-timers/)
  assert.match(output, /certbot renew --dry-run/)
  assert.doesNotMatch(output, /systemctl reload/)
})

test('certbot --apply --dry-run plans the real renewal plus nginx reload, still executing nothing', async () => {
  const output = await dryRun('certbot-renewal-check.sh', ['--apply'])
  assert.match(output, /DRY-RUN: certbot renew --non-interactive/)
  assert.match(output, /DRY-RUN: nginx -t/)
  assert.match(output, /DRY-RUN: systemctl reload nginx/)
})

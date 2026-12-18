import test from 'node:test'
import assert from 'node:assert/strict'
import { approvalState, sortApprovals } from './approval-state.js'

const now = new Date('2026-12-18T09:00:00Z')

test('expired pending approval cannot be approved but can reissue or dismiss-delete', () => {
  const state = approvalState({
    status: 'pending',
    expires_at: '2026-12-15T09:00:00Z',
    execution_status: 'pending_approval',
  }, now)
  assert.equal(state.status, 'expired')
  assert.equal(state.canDecide, false)
  assert.equal(state.canReissue, true)
  assert.equal(state.canDelete, true)
  assert.equal(state.deleteLabel, 'Dismiss & delete')
})

test('approved in-flight approval cannot be deleted', () => {
  const state = approvalState({
    status: 'approved',
    execution_status: 'running',
    expires_at: '2026-12-19T09:00:00Z',
  }, now)
  assert.equal(state.approvedInFlight, true)
  assert.equal(state.canDelete, false)
})

test('pending approvals sort before expired and history', () => {
  const sorted = sortApprovals([
    { id: 'history', status: 'denied', created_at: '2026-12-18T08:00:00Z' },
    { id: 'expired', status: 'pending', expires_at: '2026-12-17T08:00:00Z', created_at: '2026-12-17T08:00:00Z' },
    { id: 'pending', status: 'pending', expires_at: '2026-12-19T08:00:00Z', created_at: '2026-12-16T08:00:00Z' },
  ], now)
  assert.deepEqual(sorted.map((item) => item.id), ['pending', 'expired', 'history'])
})

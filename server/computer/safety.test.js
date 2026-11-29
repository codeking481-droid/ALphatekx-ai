import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isDangerousComputerLabel,
  validateComputerInput,
} from './safety.js'
import { validatePngScreenshot } from './commands.js'

test('computer screenshot is read-only and accepts no arguments', () => {
  assert.equal(validateComputerInput('computer_screenshot', {}), null)
  assert.match(validateComputerInput('computer_screenshot', { path: 'C:\\private' }), /takes no input/)
})

test('computer clicks block dangerous labels and normalize coordinates', () => {
  assert.match(validateComputerInput('computer_click', { x: 500, y: 300, target_label: 'Pay Now' }), /blocked for safety/)
  assert.equal(isDangerousComputerLabel('Delete'), true)
  assert.equal(validateComputerInput('computer_click', { x: 500, y: 300, target_label: 'Notepad canvas' }), null)
  assert.equal(validateComputerInput('computer_click', { target_label: 'Save' }), null)
  assert.match(validateComputerInput('computer_click', { target_label: 'Pay Now' }), /blocked for safety/)
  assert.match(validateComputerInput('computer_click', { x: 1001, y: 300 }), /coordinates/)
})

test('computer typing blocks passwords and limits text length', () => {
  assert.match(validateComputerInput('computer_type', { text: 'password123' }), /Never type passwords or secrets/)
  assert.match(validateComputerInput('computer_type', { text: 'my secret is abc123' }), /Never type passwords or secrets/)
  assert.match(validateComputerInput('computer_type', { text: 'x'.repeat(501) }), /at most 500/)
  assert.match(validateComputerInput('computer_type', { text: 'Hello', press_enter: true }), /separate approved actions/)
  assert.equal(validateComputerInput('computer_type', { text: 'Hello from Biz' }), null)
})

test('computer app and key allowlists fail closed', () => {
  assert.match(validateComputerInput('computer_open_app', { app_name: 'PowerShell' }), /blocked for safety/)
  assert.match(validateComputerInput('computer_open_app', { app_name: 'CMD' }), /blocked for safety/)
  assert.equal(validateComputerInput('computer_open_app', { app_name: 'Notepad' }), null)
  assert.equal(validateComputerInput('computer_open_app', { app_name: 'VS Code' }), null)
  assert.match(validateComputerInput('computer_key', { keys: 'ctrl+alt+del' }), /blocked for safety/)
  assert.match(validateComputerInput('computer_key', { keys: 'win+r' }), /blocked for safety/)
  assert.match(validateComputerInput('computer_key', { keys: 'ctrl+v' }), /not allowed/)
  assert.equal(validateComputerInput('computer_key', { keys: 'alt+tab' }), null)
})

test('computer open-file and open-URL inputs are constrained', () => {
  assert.equal(validateComputerInput('computer_open_file', { path: 'notes\\readme.txt' }), null)
  assert.match(validateComputerInput('computer_open_file', { path: '..\\secrets.txt' }), /relative path/)
  assert.match(validateComputerInput('computer_open_file', { path: 'C:\\private.txt' }), /relative path/)
  assert.equal(validateComputerInput('computer_open_url', { url: 'https://example.com/docs' }), null)
  assert.equal(validateComputerInput('computer_open_url', { url: 'http://localhost:3000' }), null)
  assert.match(validateComputerInput('computer_open_url', { url: 'file:///C:/Windows/win.ini' }), /HTTP\(S\)/)
  assert.match(validateComputerInput('computer_open_url', { url: 'https://user:pass@example.com' }), /credential-free/)
})

test('screenshot payloads accept bounded JPEG or PNG and reject invalid or oversized images', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')
  assert.deepEqual(validatePngScreenshot({ mimeType: 'image/png', data: png }), Buffer.from(png, 'base64'))
  assert.deepEqual(validatePngScreenshot({ mimeType: 'image/jpeg', data: jpeg }), Buffer.from(jpeg, 'base64'))
  assert.throws(() => validatePngScreenshot({ mimeType: 'image/jpeg', data: png }), /valid JPEG or PNG/)
  assert.throws(() => validatePngScreenshot({ mimeType: 'image/png', data: 'not-base64' }), /valid JPEG or PNG/)
  assert.throws(() => validatePngScreenshot({
    mimeType: 'image/jpeg',
    data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50 * 1024)]).toString('base64'),
  }), /under 50 KB/)
})

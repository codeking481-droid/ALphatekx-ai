import { spawn } from 'node:child_process'
import { mkdtemp, rmdir, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Jimp from 'jimp'
import { Button, FileType, Key, getActiveWindow, keyboard, mouse, screen } from '@nut-tree-fork/nut-js'
import { validateComputerInput } from './safety.js'

const APP_EXECUTABLES = Object.freeze({
  Notepad: 'notepad.exe',
  Calculator: 'calc.exe',
  Chrome: 'chrome.exe',
  Edge: 'msedge.exe',
  Paint: 'mspaint.exe',
  'File Explorer': 'explorer.exe',
})
const SAFE_TEXT_APP = /(?:^|[- ])(?:notepad|paint|calculator)(?:$|[- ])/i
const BLOCKED_TEXT_APP = /\b(?:chrome|edge|browser|password|sign.?in|login|authentication)\b/i
const KEY_MAP = Object.freeze({
  esc: [Key.Escape],
  tab: [Key.Tab],
  enter: [Key.Return],
  space: [Key.Space],
  up: [Key.Up],
  down: [Key.Down],
  left: [Key.Left],
  right: [Key.Right],
  'ctrl+c': [Key.LeftControl, Key.C],
  'ctrl+x': [Key.LeftControl, Key.X],
  'ctrl+z': [Key.LeftControl, Key.Z],
  'ctrl+y': [Key.LeftControl, Key.Y],
  'ctrl+a': [Key.LeftControl, Key.A],
  'ctrl+s': [Key.LeftControl, Key.S],
  'alt+tab': [Key.LeftAlt, Key.Tab],
  'shift+tab': [Key.LeftShift, Key.Tab],
})

export function createNutDriver({
  platform = process.platform,
  screenApi = screen,
  mouseApi = mouse,
  keyboardApi = keyboard,
  activeWindow = getActiveWindow,
  spawnProcess = spawn,
  imageProcessor = Jimp,
}) {
  return {
    async execute(action, input) {
      if (platform !== 'win32') {
        throw new Error('Computer Use needs local Biz agent running on your Windows PC - not available on server.')
      }
      const validationError = validateComputerInput(action, input)
      if (validationError) throw new Error(validationError)
      if (action === 'computer_screenshot') return { success: true, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      if (action === 'computer_open_app') {
        const executable = APP_EXECUTABLES[input.app_name]
        await launchApp(spawnProcess, executable)
        return { success: true, app_name: input.app_name, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      }
      if (action === 'computer_click') {
        const size = await getScreenSize(screenApi)
        const point = toScreenPoint(input, size)
        await assertSafeClick({ input, point, activeWindow })
        await mouseApi.setPosition(point)
        await mouseApi.click(input.button === 'right' ? Button.RIGHT : Button.LEFT)
        return { success: true, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      }
      if (action === 'computer_scroll') {
        const size = await getScreenSize(screenApi)
        await mouseApi.setPosition(toScreenPoint(input, size))
        if (input.direction === 'up') await mouseApi.scrollUp(input.amount)
        else await mouseApi.scrollDown(input.amount)
        return { success: true, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      }
      if (action === 'computer_type') {
        await assertSafeTextTarget({ activeWindow })
        await keyboardApi.type(input.text)
        if (input.press_enter) {
          await keyboardApi.pressKey(Key.Return)
          await keyboardApi.releaseKey(Key.Return)
        }
        return { success: true, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      }
      if (action === 'computer_key') {
        const keyCombo = input.keys.trim().toLowerCase().replace(/\s+/g, '').replace(/control/g, 'ctrl').replace(/escape/g, 'esc')
        const keys = KEY_MAP[keyCombo]
        if (!keys) throw new Error('This key combination is not allowed.')
        if (keyCombo === 'enter') await assertSafeTextTarget({ activeWindow })
        await keyboardApi.pressKey(...keys)
        await keyboardApi.releaseKey(...keys)
        return { success: true, ...(await captureScreenshot({ screenApi, imageProcessor })) }
      }
      throw new Error('Unknown computer action.')
    },
  }
}

async function captureScreenshot({ screenApi, imageProcessor }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'biz-computer-'))
  const filePath = path.join(directory, 'screen.png')
  try {
    await screenApi.capture('screen.png', FileType.PNG, directory)
    const image = await imageProcessor.read(filePath)
    image.scaleToFit(1920, 1080)
    image.deflateLevel(9)
    const buffer = await image.getBufferAsync(imageProcessor.MIME_PNG)
    if (buffer.length > 5 * 1024 * 1024) throw new Error('Compressed screenshot exceeded the safe 5 MB limit.')
    const [screenWidth, screenHeight] = await Promise.all([screenApi.width(), screenApi.height()])
    return {
      screenshot: { mimeType: 'image/png', data: buffer.toString('base64') },
      screen_size: { width: screenWidth, height: screenHeight },
    }
  } finally {
    await unlink(filePath).catch(() => {})
    await rmdir(directory).catch(() => {})
  }
}

function launchApp(spawnProcess, executable) {
  return new Promise((resolve, reject) => {
    const child = spawnProcess(executable, [], { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', (error) => reject(new Error(`Could not open the requested GUI app: ${error.message}`)))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

async function getScreenSize(screenApi) {
  const [width, height] = await Promise.all([screenApi.width(), screenApi.height()])
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('The local screen dimensions could not be verified.')
  }
  return { width, height }
}

function toScreenPoint(input, { width, height }) {
  return {
    x: Math.min(width - 1, Math.round(input.x * (width - 1) / 1000)),
    y: Math.min(height - 1, Math.round(input.y * (height - 1) / 1000)),
  }
}

async function assertSafeTextTarget({ activeWindow }) {
  let title = ''
  let elements
  try {
    const window = await activeWindow()
    title = await window.getTitle()
    elements = await window.getElements(200)
  } catch {
    throw new Error('Biz could not verify the active window or password-field state. Type the text yourself.')
  }
  if (BLOCKED_TEXT_APP.test(title) || !SAFE_TEXT_APP.test(title)) {
    throw new Error('Typing is limited to a verified Notepad, Paint, or Calculator window. Type sensitive fields yourself.')
  }
  if (!elements || typeof elements !== 'object') {
    throw new Error('Biz could not verify the active field. Type the text yourself.')
  }
  const focused = findFocusedElement(elements)
  if (focused && /password|credential|secret/i.test(`${focused.role || ''} ${focused.subRole || ''} ${focused.type || ''} ${focused.title || ''}`)) {
    throw new Error('Biz will not type into a password or secret field. Type it yourself.')
  }
}

async function assertSafeClick({ input, point, activeWindow }) {
  if (/\b(?:chrome|edge|browser)\b/i.test(input.target_label || '')) {
    throw new Error('The click target could not be verified. Choose a specific, visible GUI target.')
  }
  if (/\b(?:chrome|edge)\b/i.test(input.target_app || '')) {
    throw new Error('Browser clicks are blocked unless the specific target can be verified.')
  }
  let window
  try {
    window = await activeWindow()
  } catch {
    throw new Error('Biz could not verify the active window before clicking.')
  }
  let tree
  try {
    tree = await window.getElements(500)
  } catch {
    throw new Error('Biz could not verify the click target from the active window. The click was blocked.')
  }
  const labels = elementLabelsAtPoint(tree, point)
  if (labels.some((label) => /\b(?:pay|buy|checkout|delete|format|send money)\b/i.test(label))) {
    throw new Error('This button is blocked for safety.')
  }
  if (!labels.length) {
    throw new Error('Biz could not identify a safe click target from the active window. The click was blocked.')
  }
  if (input.target_label && !labels.some((label) => label.toLowerCase().includes(input.target_label.toLowerCase()))) {
    throw new Error('The visible click target does not match the label approved in Biz.')
  }
}

function findFocusedElement(root) {
  if (!root || typeof root !== 'object') return null
  if (root.isFocused) return root
  for (const child of root.children || []) {
    const found = findFocusedElement(child)
    if (found) return found
  }
  return null
}

function elementLabelsAtPoint(root, point, labels = []) {
  if (!root || typeof root !== 'object') return labels
  const region = root.region
  if (region &&
    point.x >= region.left && point.x <= region.left + region.width &&
    point.y >= region.top && point.y <= region.top + region.height) {
    const label = [root.title, root.value].filter((value) => typeof value === 'string').join(' ').trim()
    if (label) labels.push(label)
  }
  for (const child of root.children || []) elementLabelsAtPoint(child, point, labels)
  return labels
}

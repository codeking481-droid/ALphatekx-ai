import { spawn } from 'node:child_process'
import { lstat, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import Jimp from 'jimp'
// @nut-tree-fork/nut-js is a native module (needs libXtst etc. on Linux).
// It is loaded lazily, only when a desktop action actually runs without
// injected APIs, so importing this module never crashes a headless server
// or test run where desktop control is unused.
let nutModulePromise = null
function loadNut() {
  nutModulePromise ??= import('@nut-tree-fork/nut-js')
  return nutModulePromise
}
import { isSensitiveWorkspacePath, normalizeWorkspacePath } from '../tools/workspace.js'
import { isDangerousComputerLabel, validateComputerInput } from './safety.js'

const APP_EXECUTABLES = Object.freeze({
  Notepad: 'notepad.exe',
  Calculator: 'calc.exe',
  Chrome: 'chrome.exe',
  Edge: 'msedge.exe',
  Paint: 'mspaint.exe',
  'File Explorer': 'explorer.exe',
  'VS Code': 'code.exe',
})
const MAC_APP_NAMES = Object.freeze({
  Notepad: 'TextEdit',
  Calculator: 'Calculator',
  Chrome: 'Google Chrome',
  Edge: 'Microsoft Edge',
  Paint: 'Preview',
  'File Explorer': 'Finder',
  'VS Code': 'Visual Studio Code',
})
const SAFE_TEXT_APP = /(?:^|[- ])(?:notepad|paint|calculator)(?:$|[- ])/i
const SAFE_BROWSER_APP = /\b(?:chrome|edge|browser)\b/i
const SAFE_EDITOR_APP = /\b(?:code|visual studio code)\b/i
const BLOCKED_TEXT_APP = /\b(?:terminal|powershell|command prompt|password|sign.?in|login|authentication|payment|checkout|bank)\b/i
const BLOCKED_WINDOW = /\b(?:terminal|powershell|cmd|command prompt|registry|settings)\b/i
const MAX_SCREENSHOT_BYTES = 32 * 1024
const APP_WINDOW_LABELS = Object.freeze({
  Notepad: /notepad|textedit/i,
  Calculator: /calculator/i,
  Chrome: /chrome/i,
  Edge: /edge/i,
  Paint: /paint|preview/i,
  'File Explorer': /file explorer|explorer|finder/i,
  'VS Code': /visual studio code|vs code/i,
})
const KEY_NAMES = Object.freeze({
  esc: ['Escape'],
  tab: ['Tab'],
  enter: ['Return'],
  space: ['Space'],
  up: ['Up'],
  down: ['Down'],
  left: ['Left'],
  right: ['Right'],
  'ctrl+c': ['LeftControl', 'C'],
  'ctrl+x': ['LeftControl', 'X'],
  'ctrl+z': ['LeftControl', 'Z'],
  'ctrl+y': ['LeftControl', 'Y'],
  'ctrl+a': ['LeftControl', 'A'],
  'ctrl+s': ['LeftControl', 'S'],
  'alt+tab': ['LeftAlt', 'Tab'],
  'shift+tab': ['LeftShift', 'Tab'],
})

const REQUIRED_APIS = {
  computer_screenshot: ['screen'],
  computer_list_windows: ['windows', 'screen'],
  computer_open_app: ['windows', 'screen'],
  computer_open_file: ['screen'],
  computer_open_url: ['screen'],
  computer_click: ['screen', 'mouse', 'activeWindow'],
  computer_scroll: ['mouse', 'activeWindow', 'screen'],
  computer_type: ['keyboard', 'activeWindow', 'screen'],
  computer_key: ['keyboard', 'activeWindow', 'screen'],
}

export function createNutDriver({
  platform = process.platform,
  screenApi: injectedScreenApi,
  mouseApi: injectedMouseApi,
  keyboardApi: injectedKeyboardApi,
  activeWindow: injectedActiveWindow,
  windowsApi: injectedWindowsApi,
  nutApi,
  spawnProcess = spawn,
  imageProcessor = Jimp,
  wait = delay,
  workspaceRoot = process.env.BIZ_COMPUTER_WORKSPACE || process.cwd(),
}) {
  return {
    async execute(action, input) {
      if (!['win32', 'darwin'].includes(platform)) {
        throw new Error('Computer agent needs a real desktop (Windows/Mac). Do NOT run on Oracle server - run on your laptop.')
      }
      const validationError = validateComputerInput(action, input)
      if (validationError) throw new Error(validationError)
      const injected = {
        screen: injectedScreenApi,
        mouse: injectedMouseApi,
        keyboard: injectedKeyboardApi,
        activeWindow: injectedActiveWindow,
        windows: injectedWindowsApi,
      }
      const needsNut = (REQUIRED_APIS[action] || []).some((name) => !injected[name])
      const nut = nutApi || (needsNut ? await loadNut() : null)
      const screenApi = injectedScreenApi || nut?.screen
      const mouseApi = injectedMouseApi || nut?.mouse
      const keyboardApi = injectedKeyboardApi || nut?.keyboard
      const activeWindow = injectedActiveWindow || nut?.getActiveWindow
      const windowsApi = injectedWindowsApi || nut?.getWindows
      // Enum fallbacks match nut-js values; only used when every API for the
      // action was injected (tests), so the native module stays unloaded.
      const Button = nut?.Button || { LEFT: 0, RIGHT: 1 }
      const fileTypePng = nut?.FileType?.PNG ?? 0
      const capture = () => captureScreenshot({ screenApi, imageProcessor, fileTypePng })
      if (action === 'computer_screenshot') return { success: true, ...(await capture()) }
      if (action === 'computer_list_windows') {
        const windows = await listVisibleWindows(windowsApi)
        return { success: true, windows, ...(await capture()) }
      }
      if (action === 'computer_open_app') {
        const executable = platform === 'darwin' ? MAC_APP_NAMES[input.app_name] : APP_EXECUTABLES[input.app_name]
        const verification = await launchAndVerifyApp({
          spawnProcess,
          executable,
          appName: input.app_name,
          platform,
          windowsApi,
          wait,
        })
        if (!verification.verified) {
          const detail = verification.error ? ` Last error: ${verification.error}` : ''
          throw new Error(`Failed to open ${input.app_name}; tried launching it twice, but no matching window appeared.${detail}`)
        }
        return { success: true, app_name: input.app_name, ...(await capture()) }
      }
      if (action === 'computer_open_file') {
        const filePath = await resolveWorkspaceFile(workspaceRoot, input.path)
        const editor = platform === 'darwin' ? MAC_APP_NAMES.Notepad : APP_EXECUTABLES.Notepad
        await launchApp(spawnProcess, editor, [filePath], platform)
        return { success: true, path: input.path, ...(await capture()) }
      }
      if (action === 'computer_open_url') {
        const url = new URL(input.url).toString()
        const browser = platform === 'darwin' ? MAC_APP_NAMES.Chrome : APP_EXECUTABLES.Chrome
        await launchApp(spawnProcess, browser, [url], platform)
        return { success: true, url, ...(await capture()) }
      }
      if (action === 'computer_click') {
        const size = await getScreenSize(screenApi)
        const window = await activeWindow()
        const tree = await getWindowElements(window)
        const point = input.target_label && input.x === undefined
          ? pointForVisibleLabel(tree, input.target_label)
          : toScreenPoint(input, size)
        await assertSafeClick({ input, point, window, tree })
        await mouseApi.setPosition(point)
        await mouseApi.click(input.button === 'right' ? Button.RIGHT : Button.LEFT)
        return { success: true, ...(await capture()) }
      }
      if (action === 'computer_scroll') {
        await assertAllowedWindow(activeWindow)
        const size = await getScreenSize(screenApi)
        await mouseApi.setPosition(toScreenPoint(input, size))
        if (input.direction === 'up') await mouseApi.scrollUp(input.amount)
        else await mouseApi.scrollDown(input.amount)
        return { success: true, ...(await capture()) }
      }
      if (action === 'computer_type') {
        await assertSafeTextTarget({ activeWindow })
        await keyboardApi.type(input.text)
        return { success: true, ...(await capture()) }
      }
      if (action === 'computer_key') {
        const keyCombo = input.keys.trim().toLowerCase().replace(/\s+/g, '').replace(/control/g, 'ctrl').replace(/escape/g, 'esc')
        const keyNames = KEY_NAMES[keyCombo]
        if (!keyNames) throw new Error('This key combination is not allowed.')
        const keys = keyNames.map((name) => nut?.Key?.[name] ?? name)
        if (keyCombo === 'enter') await assertSafeTextTarget({ activeWindow, allowBrowser: false })
        else await assertAllowedWindow(activeWindow)
        await keyboardApi.pressKey(...keys)
        await keyboardApi.releaseKey(...keys)
        return { success: true, ...(await capture()) }
      }
      throw new Error('Unknown computer action.')
    },
  }
}

async function captureScreenshot({ screenApi, imageProcessor, fileTypePng = 0 }) {
  const fileName = `.biz-computer-${randomUUID()}.png`
  const directory = process.cwd()
  const filePath = path.join(directory, fileName)
  try {
    await screenApi.capture(fileName, fileTypePng, directory)
    const image = await imageProcessor.read(filePath)
    image.scaleToFit(800, 800)
    image.quality(60)
    let buffer
    for (const dimensions of [800, 640, 480, 360, 240]) {
      image.scaleToFit(dimensions, dimensions)
      buffer = await image.getBufferAsync(imageProcessor.MIME_JPEG)
      if (buffer.length <= MAX_SCREENSHOT_BYTES) break
    }
    if (!buffer || buffer.length > MAX_SCREENSHOT_BYTES) {
      throw new Error('The desktop screenshot could not be reduced below the 32 KB context-safe limit.')
    }
    const [screenWidth, screenHeight] = await Promise.all([screenApi.width(), screenApi.height()])
    return {
      screenshot: { mimeType: 'image/jpeg', data: buffer.toString('base64') },
      screen_size: { width: screenWidth, height: screenHeight },
    }
  } finally {
    await unlink(filePath).catch(() => {})
  }
}

async function launchAndVerifyApp({ spawnProcess, executable, appName, platform, windowsApi, wait }) {
  const expectedWindow = APP_WINDOW_LABELS[appName]
  if (!expectedWindow) throw new Error('The requested app has no verified window-title rule.')
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await launchApp(spawnProcess, executable, [], platform)
      await wait(1000)
      const windows = await windowsApi()
      if (Array.isArray(windows)) {
        for (const window of windows) {
          try {
            if (expectedWindow.test(await window.getTitle())) return { verified: true }
          } catch {
            continue
          }
        }
      }
      lastError = 'no matching window appeared'
    } catch (error) {
      lastError = error.message || 'the app launch failed'
    }
  }
  return { verified: false, error: lastError }
}

function launchApp(spawnProcess, executable, args = [], platform = process.platform) {
  return new Promise((resolve, reject) => {
    const command = platform === 'darwin' ? 'open' : executable
    const commandArgs = platform === 'darwin'
      ? ['-a', executable, ...(args.length ? ['--', ...args] : [])]
      : args
    const child = spawnProcess(command, commandArgs, { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', (error) => reject(new Error(`Could not open the requested GUI app: ${error.message}`)))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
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

async function assertSafeTextTarget({ activeWindow, allowBrowser = true }) {
  let title = ''
  let elements
  try {
    const window = await activeWindow()
    title = await window.getTitle()
    elements = await window.getElements(200)
  } catch {
    throw new Error('Biz could not verify the active window or password-field state. Type the text yourself.')
  }
  if (BLOCKED_WINDOW.test(title) || BLOCKED_TEXT_APP.test(title) ||
    (!SAFE_TEXT_APP.test(title) && !SAFE_BROWSER_APP.test(title) && !SAFE_EDITOR_APP.test(title))) {
    throw new Error('Typing is limited to a verified, non-sensitive text window. Type sensitive fields yourself.')
  }
  if (!elements || typeof elements !== 'object') {
    throw new Error('Biz could not verify the active field. Type the text yourself.')
  }
  const focused = findFocusedElement(elements)
  const focusedDetails = focused
    ? `${focused.role || ''} ${focused.subRole || ''} ${focused.type || ''} ${focused.title || ''}`
    : ''
  if (/terminal|powershell|cmd|command prompt|registry|settings/i.test(focusedDetails)) {
    throw new Error('Typing in Terminal, PowerShell, CMD, Registry, or Settings is blocked.')
  }
  if (/password|credential|secret/i.test(focusedDetails)) {
    throw new Error('Biz will not type into a password or secret field. Type it yourself.')
  }
  if ((SAFE_BROWSER_APP.test(title) || SAFE_EDITOR_APP.test(title)) && (!focused ||
    !/text|edit|input|document|textbox/i.test(`${focused.role || ''} ${focused.subRole || ''} ${focused.type || ''}`))) {
    throw new Error('Biz could not verify a focused, non-secret text field. Type the text yourself.')
  }
  if (!allowBrowser && SAFE_BROWSER_APP.test(title)) {
    throw new Error('Pressing Enter in a browser is blocked because it may submit a form.')
  }
}

async function assertSafeClick({ input, point, window, tree }) {
  const title = await window.getTitle()
  if (BLOCKED_WINDOW.test(title) || BLOCKED_TEXT_APP.test(title)) {
    throw new Error('Clicks in blocked system or sensitive windows are not allowed.')
  }
  const labels = elementLabelsAtPoint(tree, point)
  if (labels.some((label) => BLOCKED_WINDOW.test(label))) {
    throw new Error('Clicks in Terminal, PowerShell, CMD, Registry, or Settings are blocked.')
  }
  if (labels.some((label) => isDangerousComputerLabel(label))) {
    throw new Error('This button is blocked for safety.')
  }
  if (!labels.length) {
    throw new Error('Biz could not identify a safe click target from the active window. The click was blocked.')
  }
  if (input.target_label && !labels.some((label) => label.toLowerCase().includes(input.target_label.trim().toLowerCase()))) {
    throw new Error('The visible click target does not match the label approved in Biz.')
  }
}

async function assertAllowedWindow(activeWindow) {
  try {
    const window = await activeWindow()
    const title = await window.getTitle()
    if (BLOCKED_WINDOW.test(title)) throw new Error('This action is blocked in Terminal, PowerShell, CMD, Registry, or Settings.')
    const elements = await window.getElements(200)
    const focused = findFocusedElement(elements)
    if (focused && BLOCKED_WINDOW.test(`${focused.role || ''} ${focused.subRole || ''} ${focused.type || ''} ${focused.title || ''}`)) {
      throw new Error('This action is blocked in Terminal, PowerShell, CMD, Registry, or Settings.')
    }
  } catch (error) {
    if (/This action is blocked/.test(error.message)) throw error
    throw new Error('Biz could not verify the active window. The action was blocked.')
  }
}

async function getWindowElements(window) {
  try {
    return await window.getElements(500)
  } catch {
    throw new Error('Biz could not verify the click target from the active window. The click was blocked.')
  }
}

function pointForVisibleLabel(tree, targetLabel) {
  const matches = []
  findLabelRegions(tree, targetLabel.trim().toLowerCase(), matches)
  if (matches.length !== 1) {
    throw new Error(matches.length
      ? 'The visible label is ambiguous. Use a screenshot and a specific target.'
      : 'Biz could not find that visible label in the active window.')
  }
  const region = matches[0]
  return {
    x: Math.round(region.left + region.width / 2),
    y: Math.round(region.top + region.height / 2),
  }
}

function findLabelRegions(root, targetLabel, matches = []) {
  if (!root || typeof root !== 'object') return matches
  const label = [root.title, root.value].filter((value) => typeof value === 'string').join(' ').trim()
  const region = root.region
  if (label.toLowerCase() === targetLabel && region &&
    Number.isFinite(region.left) && Number.isFinite(region.top) &&
    Number.isFinite(region.width) && Number.isFinite(region.height) &&
    region.width > 0 && region.height > 0) {
    matches.push(region)
  }
  for (const child of root.children || []) findLabelRegions(child, targetLabel, matches)
  return matches
}

async function listVisibleWindows(windowsApi) {
  const windows = await windowsApi()
  if (!Array.isArray(windows)) throw new Error('Visible windows could not be listed safely.')
  const result = []
  for (const window of windows.slice(0, 100)) {
    try {
      const [title, region] = await Promise.all([window.getTitle(), window.getRegion()])
      if (typeof title === 'string' && title.trim() && region?.width > 0 && region?.height > 0) {
        result.push({ title: title.trim().slice(0, 250) })
      }
    } catch {
      continue
    }
  }
  return result
}

async function resolveWorkspaceFile(workspaceRoot, relativePath) {
  let segments
  try {
    segments = normalizeWorkspacePath(relativePath)
  } catch (error) {
    throw new Error(error.message || 'The requested file path is not available.')
  }
  if (isSensitiveWorkspacePath(relativePath)) {
    throw new Error('Workspace files that may contain secrets cannot be opened through Biz.')
  }
  const root = await realpath(workspaceRoot)
  let current = root
  for (const segment of segments) {
    current = path.join(current, segment)
    const entry = await lstat(current)
    if (entry.isSymbolicLink()) throw new Error('Symbolic links are not allowed in local workspace paths.')
  }
  const file = await realpath(current)
  const relative = path.relative(root, file)
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
    throw new Error('The requested file is outside the configured local workspace.')
  }
  const entry = await lstat(file)
  if (!entry.isFile()) throw new Error('Only an existing regular workspace file can be opened.')
  return file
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

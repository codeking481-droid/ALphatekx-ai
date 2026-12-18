// Deterministic edit of an existing workspace coding project.
//
// Owner failure 2026-12-18: "In biz-coding-test, add a multiply(a,b)
// function and a test for it, run tests, show changed files." fell to
// the model planner / fuzzy skills and died as invalid JSON, missing
// detail, or a manage-linkedin hijack. Adding an inferable function
// (+ test) to a named existing project is fully deterministic:
// locate project -> read source/test -> prepare exact staged patch
// (checks run in staging) -> approval of the exact diff -> apply ->
// run tests -> show changed files. No model, no skill, no MCP.
import { codingAssertion, codingFunctionCode, parseCodingFunction } from './coder-creation.js'

const PROJECT_TOKEN = '[a-z0-9][a-z0-9-]{1,40}'
const STOP_PROJECTS = new Set(['the', 'my', 'this', 'that', 'a', 'an', 'project', 'repo', 'repository', 'codebase', 'app'])

export function parseCodingEdit(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  const text = message.trim()
  if (/\b(?:do\s+not|don't|never)\s+(?:change|edit|modify|touch)\b/i.test(text)) return null
  // Creation of a new project keeps the creation road.
  if (/^\s*(?:please\s+)?(?:create|build|make|scaffold|start)\b[\s\S]{0,60}\b(?:project|script|library|module|package)\b/i.test(text)) return null
  const editVerb = /\b(?:add|implement|introduce|edit|update|modify|change|patch|fix|extend)\b/i.test(text)
  if (!editVerb) return null
  const fn = parseCodingFunction(text)
  if (!fn) return null
  const projectMatch =
    new RegExp(`^\\s*(?:in|inside|within)\\s+(?:the\\s+)?(?:project\\s+)?["'\`]?(${PROJECT_TOKEN})["'\`]?\\s*[, ]`, 'i').exec(text)
    || new RegExp(`\\b(?:in|inside|within|to)\\s+(?:the\\s+)?(?:project\\s+)?["'\`]?(${PROJECT_TOKEN})["'\`]?\\b`, 'i').exec(text)
    || new RegExp(`\\bproject\\s+(?:called\\s+|named\\s+)?["'\`]?(${PROJECT_TOKEN})["'\`]?\\b`, 'i').exec(text)
  let projectName = projectMatch?.[1]?.toLowerCase() || null
  if (projectName && (STOP_PROJECTS.has(projectName) || projectName === fn.name.toLowerCase())) projectName = null
  // A named existing project (or an explicit test/run/show-files edit
  // shape) is required; a bare "add a function" chat stays conversational.
  const editShape = /\b(?:run|execute)\b[\s\S]{0,30}\btests?\b|\bshow\b[\s\S]{0,40}\b(?:changed\s+)?files?\b|\btest\s+for\s+it\b/i.test(text)
  if (!projectName && !editShape) return null
  return {
    projectName,
    function: fn,
    addTest: /\b(?:and\s+)?(?:a\s+)?tests?\b/i.test(text),
    runTest: /\b(?:run|execute)\b[\s\S]{0,30}\btests?\b|\btests?\b[\s\S]{0,30}\b(?:run|pass)\b/i.test(text) || /\btest\s+for\s+it\b/i.test(text),
    showFiles: /\bshow\b[\s\S]{0,40}\b(?:changed\s+)?files?\b/i.test(text),
  }
}

function pickSource(entries) {
  const files = entries.filter((e) => e.kind === 'file').map((e) => e.path)
  const score = (path) => {
    if (/\.(test|spec)\.[a-z]+$/i.test(path) || /(^|\/)tests?\//.test(path)) return -1
    if (/^src\/index\.(js|ts|mjs|cjs)$/.test(path)) return 100
    if (/^src\/main\.(js|ts|py)$/.test(path)) return 90
    if (/^index\.(js|ts|mjs|cjs)$/.test(path)) return 85
    if (/^src\/[^/]+\.(js|ts|py)$/.test(path)) return 70
    if (/^lib\/index\.(js|ts)$/.test(path)) return 65
    if (/^[^/]+\.(js|ts|py)$/.test(path) && !/config|setup/.test(path)) return 50
    if (/\.(js|ts|py)$/.test(path)) return 30
    return -1
  }
  return files.map((path) => ({ path, score: score(path) }))
    .filter((f) => f.score >= 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))[0]?.path || null
}

function pickTest(entries, sourcePath) {
  const files = entries.filter((e) => e.kind === 'file').map((e) => e.path)
  const ext = sourcePath.split('.').pop()
  const candidates = files.filter((path) =>
    /\.(test|spec)\.(js|ts|mjs|cjs)$/i.test(path) || /(^|\/)test_[^/]+\.py$/i.test(path) || /(^|\/)[^/]+_test\.py$/i.test(path))
  const sameExt = candidates.filter((path) => path.endsWith(`.${ext}`))
  return (sameExt.length ? sameExt : candidates).sort()[0] || null
}

function languageOf(path) {
  if (path.endsWith('.py')) return 'python'
  if (path.endsWith('.ts')) return 'typescript'
  return 'javascript'
}

function functionPresent(content, fn) {
  return new RegExp(`\\b(?:function\\s+${fn.name}\\s*\\(|def\\s+${fn.name}\\s*\\(|(?:const|let|var)\\s+${fn.name}\\s*=|exports\\.${fn.name}\\s*=)`).test(content)
}
function testPresent(content, fn) {
  return new RegExp(`\\b${fn.name}\\s*\\(`).test(content)
}

function appendJsFunction(content, fn, language) {
  const code = codingFunctionCode(language, fn)
  if (/module\.exports|exports\./.test(content) && !/^\s*export\b/m.test(content)) {
    return `${content.trimEnd()}\n\nfunction ${fn.name}(${fn.params.join(', ')}) {\n  ${code.split('\n')[1].trim()}\n}\n\nexports.${fn.name} = ${fn.name};\n`
  }
  return `${content.trimEnd()}\n\n${code}`
}

function updateJsTest(content, fn, sourcePath, testPath, language) {
  let next = content
  // Named import from the source module: add the new name.
  const importRe = /import\s*\{([^}]*)\}\s*from\s*(['"][^'"]+['"])/g
  let updatedImport = false
  next = next.replace(importRe, (whole, names, spec) => {
    if (updatedImport) return whole
    const list = names.split(',').map((n) => n.trim()).filter(Boolean)
    if (!list.includes(fn.name)) list.push(fn.name)
    updatedImport = true
    return `import { ${list.join(', ')} } from ${spec}`
  })
  if (!updatedImport && !new RegExp(`\\b${fn.name}\\b`).test(next)) {
    const rel = relativeImport(testPath, sourcePath)
    next = `import { ${fn.name} } from '${rel}';\n${next}`
  }
  const assertion = codingAssertion(language, fn)
  const block = `\ntest('${fn.name} works', () => {\n  ${assertion}\n});\n`
  return `${next.trimEnd()}\n${block}`
}

function relativeImport(fromPath, toPath) {
  const fromDir = fromPath.split('/').slice(0, -1)
  const toParts = toPath.split('/')
  let common = 0
  while (common < fromDir.length && common < toParts.length - 1 && fromDir[common] === toParts[common]) common += 1
  const ups = fromDir.length - common
  const rel = `${'../'.repeat(ups)}${toParts.slice(common).join('/')}`
  return rel.startsWith('.') ? rel : `./${rel}`
}

function newJsTest(fn, sourcePath, testPath, language) {
  return `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { ${fn.name} } from '${relativeImport(testPath, sourcePath)}';\n\ntest('${fn.name} works', () => {\n  ${codingAssertion(language, fn)}\n});\n`
}

function updatePyTest(content, fn, sourcePath) {
  const moduleName = sourcePath.split('/').pop().replace(/\.py$/, '')
  let next = content
  const importRe = new RegExp(`from\\s+${moduleName}\\s+import\\s+([^\\n]+)`)
  if (importRe.test(next)) {
    next = next.replace(importRe, (whole, names) => {
      const list = names.split(',').map((n) => n.trim()).filter(Boolean)
      if (!list.includes(fn.name)) list.push(fn.name)
      return `from ${moduleName} import ${list.join(', ')}`
    })
  } else if (!new RegExp(`\\b${fn.name}\\b`).test(next)) {
    next = `from ${moduleName} import ${fn.name}\n${next}`
  }
  const assertion = codingAssertion('python', fn).replace(/\n\s+/g, '\n        ')
  const method = `\n    def test_${fn.name}(self):\n        ${assertion}\n`
  if (/if __name__ == ["']__main__["']:/.test(next)) {
    return next.replace(/\nif __name__ == ["']__main__["']:/, `${method}\nif __name__ == "__main__":`)
  }
  return `${next.trimEnd()}\n${method}`
}

// Build exact patch ops from the project's real current files.
// reads: { [path]: content }. Returns { ops, sourcePath, testPath,
// language, alreadyDone, changedFiles }.
export function buildCodingEditPatch(intent, entries, reads) {
  const sourcePath = pickSource(entries)
  if (!sourcePath) return { error: 'No editable source file (src/index, index, main, or a module file) was found in the project.' }
  const language = languageOf(sourcePath)
  const sourceContent = reads[sourcePath]
  if (typeof sourceContent !== 'string') return { error: `Could not read ${sourcePath}.` }
  const fn = intent.function
  const ops = []
  const changedFiles = []
  if (!functionPresent(sourceContent, fn)) {
    const next = language === 'python'
      ? `${sourceContent.trimEnd()}\n\n\n${codingFunctionCode(language, fn)}`
      : appendJsFunction(sourceContent, fn, language)
    ops.push({ op: 'replace', path: sourcePath, old_text: sourceContent, new_text: next })
    changedFiles.push({ path: sourcePath, content: next })
  }
  let testPath = pickTest(entries, sourcePath)
  if (intent.addTest) {
    if (!testPath) {
      testPath = language === 'python'
        ? `tests/test_${sourcePath.split('/').pop().replace(/\.py$/, '')}.py`
        : `test/index.test.${language === 'typescript' ? 'ts' : 'js'}`
      const content = language === 'python'
        ? `import sys\nimport unittest\nfrom pathlib import Path\n\nsys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))\n\nfrom ${sourcePath.split('/').pop().replace(/\.py$/, '')} import ${fn.name}\n\n\nclass ${fn.name[0].toUpperCase() + fn.name.slice(1)}Test(unittest.TestCase):\n    def test_${fn.name}(self):\n        ${codingAssertion(language, fn).replace(/\n\s+/g, '\n        ')}\n\n\nif __name__ == "__main__":\n    unittest.main()\n`
        : newJsTest(fn, sourcePath, testPath, language)
      ops.push({ op: 'create', path: testPath, content })
      changedFiles.push({ path: testPath, content })
    } else {
      const testContent = reads[testPath]
      if (typeof testContent !== 'string') return { error: `Could not read ${testPath}.` }
      if (!testPresent(testContent, fn)) {
        const next = language === 'python'
          ? updatePyTest(testContent, fn, sourcePath)
          : updateJsTest(testContent, fn, sourcePath, testPath, language)
        ops.push({ op: 'replace', path: testPath, old_text: testContent, new_text: next })
        changedFiles.push({ path: testPath, content: next })
      }
    }
  }
  return {
    ops, sourcePath, testPath, language, changedFiles,
    alreadyDone: ops.length === 0,
  }
}

export function evaluateCodingEditLedger(intent, planGraph, executionReport) {
  const outputOf = (id) => {
    const state = executionReport?.tasks?.find((t) => t.taskId === id)
    return state && ['verified', 'executed', 'complete'].includes(state.status) ? state.output : null
  }
  const prepare = outputOf('prepare-patch')
  const apply = outputOf('apply-patch')
  const check = outputOf('run-project-test')
  const awaitingApproval = executionReport?.status === 'awaiting_approval'
  const prepareChecksPassed = !prepare?.checks?.ran || prepare.checks.passed === true
  const testPassed = Boolean(check?.passed && check.ran > 0) || Boolean(prepare?.checks?.passed && prepare.checks.ran > 0 && apply)
  const alreadyDone = !planGraph?.tasks?.some((t) => t.id === 'prepare-patch')
  const missing = []
  if (!alreadyDone && !prepare && !apply) missing.push('prepared exact diff')
  if (prepare && !prepareChecksPassed) missing.push('passing checks in staging')
  if (!apply && !awaitingApproval) missing.push('approved patch applied')
  if (intent.runTest && apply && !testPassed) missing.push('passing test run after apply')
  return {
    complete: alreadyDone
      ? Boolean(check?.passed && check.ran > 0)
      : Boolean(apply) && prepareChecksPassed && (!intent.runTest || testPassed),
    alreadyDone, awaitingApproval, prepare, apply, check, testPassed, missing,
  }
}

export function renderCodingEditReply(intent, ledger, planGraph, executionReport) {
  if (!ledger) return null
  const fn = intent.function
  const prepareTask = planGraph?.tasks?.find((t) => t.id === 'prepare-patch')
  const changed = (prepareTask?.toolInput?.ops || []).map((op) => ({
    path: op.path,
    content: op.new_text || op.content || '',
  }))
  const diff = ledger.prepare?.diff || ''
  const lines = []
  if (ledger.awaitingApproval && ledger.prepare) {
    lines.push(
      `Prepared the exact patch for **${intent.projectName}** — add \`${fn.name}(${fn.params.join(', ')})\`${intent.addTest ? ' and its test' : ''}. Staging checks ${ledger.prepare.checks?.ran ? (ledger.prepare.checks.passed ? 'passed' : 'did not pass') : 'were not run'}. Nothing is applied yet.`,
      '',
      'Review the exact diff in [Approvals](/approvals) and approve it to apply, run the tests, and show the changed files.',
    )
  } else if (ledger.complete && ledger.alreadyDone) {
    lines.push(`\`${fn.name}(${fn.params.join(', ')})\`${intent.addTest ? ' and its test are' : ' is'} already in **${intent.projectName}** — no change was needed, and the tests passed.`)
  } else if (ledger.complete) {
    lines.push(`Added \`${fn.name}(${fn.params.join(', ')})\`${intent.addTest ? ' and its test' : ''} to **${intent.projectName}** and the tests passed.`)
  } else if (ledger.prepare || ledger.apply) {
    lines.push(`Partial — the ${intent.projectName} patch is not fully verified yet. Still missing: ${ledger.missing.join(', ') || 'verification'}. Nothing was faked as done.`)
  } else {
    const failed = executionReport?.tasks?.find((t) => t.status === 'failed')
    lines.push(`Partial — I could not prepare the ${intent.projectName} patch${failed?.error ? `: ${String(failed.error).replace(/\.+$/, '')}` : ''}. No code was changed.`)
  }
  if (diff) {
    lines.push('', 'Exact diff:', '', '```diff', diff.trimEnd().slice(0, 6000), '```')
  }
  if (changed.length && (ledger.complete || ledger.awaitingApproval)) {
    lines.push('', ledger.complete ? 'Changed files:' : 'Files that will change:')
    for (const file of changed) {
      const fence = file.path.endsWith('.py') ? 'python' : file.path.endsWith('.ts') ? 'typescript' : 'javascript'
      lines.push('', `**${intent.projectName}/${file.path}**`, '', `\`\`\`${fence}`, file.content.trimEnd(), '```')
    }
  }
  const check = ledger.check || ledger.prepare?.checks
  if (check?.checks?.length) {
    const testCheck = check.checks.find((entry) => entry.name === 'test')
    if (testCheck) {
      lines.push('', `Test result: **${testCheck.status}**${check.road ? ` (${check.road})` : ''}.`)
    }
  }
  return lines.join('\n')
}

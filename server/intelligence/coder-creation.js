// Deterministic small coding-project creation.
//
// Owner failure 2026-12-18: "Create a small JavaScript project called
// biz-coding-test with a function add(a,b), a test for it, run the
// test, and show me the files." was sent to the model planner as a
// website build (package.json build script + index.html required), the
// planner could not fill it, and Biz dead-ended on "a required detail
// was missing". A small library/script project with a named function
// and a test is fully inferable from the sentence: project name,
// language, function, files and test are all deterministic. Route it
// to file_write (new files direct, existing different files approval)
// plus the sandbox check runner, with a completion ledger so Biz can
// never claim Done before files + test are verified.

const OPERATIONS = [
  { keys: ['add', 'sum', 'plus'], kind: 'add', params: ['a', 'b'] },
  { keys: ['subtract', 'difference', 'minus'], kind: 'subtract', params: ['a', 'b'] },
  { keys: ['multiply', 'product', 'times'], kind: 'multiply', params: ['a', 'b'] },
  { keys: ['divide', 'quotient'], kind: 'divide', params: ['a', 'b'] },
  { keys: ['square'], kind: 'square', params: ['value'] },
  { keys: ['cube'], kind: 'cube', params: ['value'] },
  { keys: ['double'], kind: 'double', params: ['value'] },
  { keys: ['triple'], kind: 'triple', params: ['value'] },
  { keys: ['iseven', 'even'], kind: 'isEven', params: ['value'] },
  { keys: ['isodd', 'odd'], kind: 'isOdd', params: ['value'] },
  { keys: ['greet', 'hello', 'welcome'], kind: 'greet', params: ['name'] },
  { keys: ['reverse'], kind: 'reverse', params: ['value'] },
  { keys: ['capitalize', 'capitalise'], kind: 'capitalize', params: ['value'] },
  { keys: ['slugify'], kind: 'slugify', params: ['value'] },
  { keys: ['clamp'], kind: 'clamp', params: ['value', 'min', 'max'] },
  { keys: ['average', 'mean'], kind: 'average', params: ['values'] },
  { keys: ['factorial'], kind: 'factorial', params: ['value'] },
  { keys: ['fibonacci'], kind: 'fibonacci', params: ['value'] },
  { keys: ['ispalindrome', 'palindrome'], kind: 'isPalindrome', params: ['value'] },
  { keys: ['countwords', 'wordcount'], kind: 'countWords', params: ['value'] },
  { keys: ['fullname'], kind: 'fullName', params: ['firstName', 'lastName'] },
  { keys: ['identity', 'echo'], kind: 'identity', params: ['value'] },
]

const PHRASE_OPERATIONS = [
  [/\b(?:adds?|sums?)\b[\s\S]{0,40}\b(?:two\s+)?numbers?\b/i, 'add'],
  [/\bsubtracts?\b/i, 'subtract'],
  [/\bmultipl(?:y|ies)\b/i, 'multiply'],
  [/\bdivides?\b/i, 'divide'],
  [/\bsquares?\b[\s\S]{0,30}\bnumber\b/i, 'square'],
  [/\bdoubles?\b[\s\S]{0,30}\bnumber\b/i, 'double'],
  [/\bchecks?\b[\s\S]{0,40}\beven\b/i, 'isEven'],
  [/\bchecks?\b[\s\S]{0,40}\bodd\b/i, 'isOdd'],
  [/\bgreets?\b/i, 'greet'],
  [/\breverses?\b[\s\S]{0,30}\b(?:string|text)\b/i, 'reverse'],
]

function slug(value) {
  const cleaned = String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41)
  return /^[a-z0-9][a-z0-9-]{0,40}$/.test(cleaned) ? cleaned : null
}

function operationForName(name) {
  const normalized = String(name || '').toLowerCase().replace(/[^a-z]/g, '')
  return OPERATIONS.find((op) => op.keys.includes(normalized)) || null
}

function operationForKind(kind) {
  return OPERATIONS.find((op) => op.kind === kind) || null
}

export function parseCodingFunction(text) {
  const signature = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(text)
    || /\b([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?:function|method)\b/i.exec(text)
  const named = /\bfunction\s+(?:called\s+|named\s+)([A-Za-z_$][\w$]*)/i.exec(text)
    || /\b(?:called|named)\s+([A-Za-z_$][\w$]*)\s+function\b/i.exec(text)
    || /\ban?\s+([A-Za-z_$][\w$]*)\s+function\b/i.exec(text)
  const name = signature?.[1] || named?.[1] || null
  let operation = name ? operationForName(name) : null
  if (!operation) {
    const phrase = PHRASE_OPERATIONS.find(([pattern]) => pattern.test(text))
    if (phrase) operation = operationForKind(phrase[1])
  }
  if (!operation) return null
  const functionName = name || operation.kind
  const rawParams = signature?.[2]
    ? signature[2].split(',').map((p) => p.trim()).filter((p) => /^[A-Za-z_$][\w$]*$/.test(p))
    : []
  const params = rawParams.length ? rawParams.slice(0, 5) : operation.params
  return { name: functionName, params, kind: operation.kind }
}

export function parseCodingCreation(message) {
  if (typeof message !== 'string' || !message.trim()) return null
  const text = message.trim()
  const createVerb = /^\s*(?:(?:please|kindly)\s+)?(?:(?:can|could|would)\s+you\s+|i\s+(?:want|need)(?:\s+you)?\s+to\s+)?(?:create|build|make|write|develop|code|scaffold|start)\b/i.test(text)
  if (!createVerb) return null
  const website = /\b(?:website|web\s+app|webpage|landing\s+page|site)\b/i.test(text)
  const projectWord = /\b(?:project|script|library|module|package|cli|utility|util)\b/i.test(text)
  const language = /\btypescript\b|\bts\b/i.test(text) ? 'typescript'
    : /\bpython\b/i.test(text) ? 'python'
    : /\bjavascript\b|\bnode(?:\.js)?\b|\bjs\b/i.test(text) ? 'javascript'
    : null
  const fn = parseCodingFunction(text)
  // Websites/apps keep the model coder workflow (design is not
  // inferable); a deterministic scaffold only wins when the request
  // is a small code project with an inferable function.
  if (website && !fn) return null
  if (!projectWord && !fn) return null
  if (!fn && !language) return null
  if (!fn) return null
  const namedProject = /\b(?:project|script|library|module|package|cli)\s+(?:called\s+|named\s+)["'`]?([a-z0-9][a-z0-9._-]{1,60})["'`]?/i.exec(text)
    || /\bcalled\s+["'`]?([a-z0-9][a-z0-9._-]{1,60})["'`]?\s+(?:project|script|library|module|package)\b/i.exec(text)
  const projectName = slug(namedProject?.[1])
    || slug(`${fn.name.replace(/([a-z])([A-Z])/g, '$1-$2')}-utils`)
    || 'biz-coding-project'
  return {
    projectName,
    language: language || 'javascript',
    function: fn,
    runTest: /\b(?:run|execute)\b[\s\S]{0,30}\btests?\b|\btests?\b[\s\S]{0,30}\b(?:run|pass)\b/i.test(text)
      || /\bwith\s+a\s+test\b/i.test(text),
    showFiles: /\bshow\b[\s\S]{0,40}\bfiles?\b/i.test(text),
  }
}

function jsBody(kind, params) {
  const [a, b, c] = params
  switch (kind) {
    case 'add': return `return ${a} + ${b};`
    case 'subtract': return `return ${a} - ${b};`
    case 'multiply': return `return ${a} * ${b};`
    case 'divide': return `return ${a} / ${b};`
    case 'square': return `return ${a} * ${a};`
    case 'cube': return `return ${a} * ${a} * ${a};`
    case 'double': return `return ${a} * 2;`
    case 'triple': return `return ${a} * 3;`
    case 'isEven': return `return ${a} % 2 === 0;`
    case 'isOdd': return `return Math.abs(${a} % 2) === 1;`
    case 'greet': return 'return `Hello, ${' + a + '}!`;'
    case 'reverse': return `return [...String(${a})].reverse().join('');`
    case 'capitalize': return `const text = String(${a});\n  return text.charAt(0).toUpperCase() + text.slice(1);`
    case 'slugify': return `return String(${a}).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');`
    case 'clamp': return `return Math.min(${c}, Math.max(${b}, ${a}));`
    case 'average': return `return ${a}.reduce((sum, value) => sum + value, 0) / ${a}.length;`
    case 'factorial': return `let result = 1;\n  for (let n = 2; n <= ${a}; n += 1) result *= n;\n  return result;`
    case 'fibonacci': return `let previous = 0;\n  let current = 1;\n  for (let n = 0; n < ${a}; n += 1) {\n    [previous, current] = [current, previous + current];\n  }\n  return previous;`
    case 'isPalindrome': return `const text = String(${a}).toLowerCase().replace(/[^a-z0-9]/g, '');\n  return text === [...text].reverse().join('');`
    case 'countWords': return `const text = String(${a}).trim();\n  return text ? text.split(/\\s+/).length : 0;`
    case 'fullName': return 'return `${' + a + '} ${' + b + '}`.trim();'
    default: return `return ${a};`
  }
}

function jsAssertion(kind, name) {
  switch (kind) {
    case 'add': return `assert.equal(${name}(2, 3), 5);`
    case 'subtract': return `assert.equal(${name}(7, 2), 5);`
    case 'multiply': return `assert.equal(${name}(3, 4), 12);`
    case 'divide': return `assert.equal(${name}(12, 3), 4);`
    case 'square': return `assert.equal(${name}(5), 25);`
    case 'cube': return `assert.equal(${name}(3), 27);`
    case 'double': return `assert.equal(${name}(21), 42);`
    case 'triple': return `assert.equal(${name}(14), 42);`
    case 'isEven': return `assert.equal(${name}(4), true);\n  assert.equal(${name}(5), false);`
    case 'isOdd': return `assert.equal(${name}(5), true);\n  assert.equal(${name}(4), false);`
    case 'greet': return `assert.equal(${name}('Biz'), 'Hello, Biz!');`
    case 'reverse': return `assert.equal(${name}('biz'), 'zib');`
    case 'capitalize': return `assert.equal(${name}('biz'), 'Biz');`
    case 'slugify': return `assert.equal(${name}('Hello Biz World'), 'hello-biz-world');`
    case 'clamp': return `assert.equal(${name}(15, 0, 10), 10);`
    case 'average': return `assert.equal(${name}([2, 4, 6]), 4);`
    case 'factorial': return `assert.equal(${name}(5), 120);`
    case 'fibonacci': return `assert.equal(${name}(10), 55);`
    case 'isPalindrome': return `assert.equal(${name}('racecar'), true);`
    case 'countWords': return `assert.equal(${name}('Biz builds things'), 3);`
    case 'fullName': return `assert.equal(${name}('Gift', 'Onah'), 'Gift Onah');`
    default: return `assert.equal(${name}('biz'), 'biz');`
  }
}

function tsTypes(kind, params) {
  const stringKinds = ['greet', 'reverse', 'capitalize', 'slugify', 'isPalindrome', 'countWords']
  const paramType = (param) => kind === 'average' ? 'number[]'
    : stringKinds.includes(kind) || kind === 'fullName' ? 'string'
    : kind === 'identity' ? 'unknown' : 'number'
  const returnType = ['isEven', 'isOdd', 'isPalindrome'].includes(kind) ? 'boolean'
    : ['greet', 'reverse', 'capitalize', 'slugify', 'fullName'].includes(kind) ? 'string'
    : kind === 'identity' ? 'unknown' : 'number'
  return {
    signature: params.map((p) => `${p}: ${paramType(p)}`).join(', '),
    returnType,
  }
}

function pyBody(kind, params) {
  const [a, b, c] = params
  switch (kind) {
    case 'add': return `return ${a} + ${b}`
    case 'subtract': return `return ${a} - ${b}`
    case 'multiply': return `return ${a} * ${b}`
    case 'divide': return `return ${a} / ${b}`
    case 'square': return `return ${a} * ${a}`
    case 'cube': return `return ${a} * ${a} * ${a}`
    case 'double': return `return ${a} * 2`
    case 'triple': return `return ${a} * 3`
    case 'isEven': return `return ${a} % 2 == 0`
    case 'isOdd': return `return abs(${a} % 2) == 1`
    case 'greet': return `return f"Hello, {${a}}!"`
    case 'reverse': return `return str(${a})[::-1]`
    case 'capitalize': return `text = str(${a})\n    return text[:1].upper() + text[1:]`
    case 'slugify': return `return "-".join(str(${a}).strip().lower().split())`
    case 'clamp': return `return min(${c}, max(${b}, ${a}))`
    case 'average': return `return sum(${a}) / len(${a})`
    case 'factorial': return `result = 1\n    for n in range(2, ${a} + 1):\n        result *= n\n    return result`
    case 'fibonacci': return `previous, current = 0, 1\n    for _ in range(${a}):\n        previous, current = current, previous + current\n    return previous`
    case 'isPalindrome': return `text = "".join(ch for ch in str(${a}).lower() if ch.isalnum())\n    return text == text[::-1]`
    case 'countWords': return `return len(str(${a}).split())`
    case 'fullName': return `return f"{${a}} {${b}}".strip()`
    default: return `return ${a}`
  }
}

function pyAssertion(kind, name) {
  const js = jsAssertion(kind, name)
  return js
    .replace(/assert\.equal\((.+),\s*(.+)\);/g, 'self.assertEqual($1, $2)')
    .replace(/'([^']*)'/g, '"$1"')
    .replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False')
    .replace(/\[2, 4, 6\]/g, '[2, 4, 6]')
}

export function scaffoldCodingProject(intent) {
  const { projectName, language, function: fn } = intent
  const readme = `# ${projectName}\n\nA small ${language} project created by Biz.\n\n- Function: \`${fn.name}(${fn.params.join(', ')})\`\n- Test: ${language === 'python' ? '`python3 -m unittest discover -s tests -v`' : '`npm test`'}\n`
  if (language === 'python') {
    const moduleName = projectName.replace(/-/g, '_')
    return [
      { path: `src/${moduleName}.py`, content: `def ${fn.name}(${fn.params.join(', ')}):\n    ${pyBody(fn.kind, fn.params)}\n` },
      {
        path: `tests/test_${moduleName}.py`,
        content: `import sys\nimport unittest\nfrom pathlib import Path\n\nsys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))\n\nfrom ${moduleName} import ${fn.name}\n\n\nclass ${fn.name[0].toUpperCase() + fn.name.slice(1)}Test(unittest.TestCase):\n    def test_${fn.name}(self):\n        ${pyAssertion(fn.kind, fn.name).replace(/\n\s+/g, '\n        ')}\n\n\nif __name__ == "__main__":\n    unittest.main()\n`,
      },
      { path: 'README.md', content: readme },
    ]
  }
  const isTs = language === 'typescript'
  const ext = isTs ? 'ts' : 'js'
  const types = isTs ? tsTypes(fn.kind, fn.params) : null
  const signature = isTs ? types.signature : fn.params.join(', ')
  const returnType = isTs ? `: ${types.returnType}` : ''
  return [
    {
      path: 'package.json',
      content: `${JSON.stringify({
        name: projectName,
        version: '1.0.0',
        private: true,
        type: 'module',
        scripts: {
          test: isTs ? 'node --experimental-strip-types --test' : 'node --test',
          build: `node --check src/index.${ext}`,
        },
      }, null, 2)}\n`,
    },
    {
      path: `src/index.${ext}`,
      content: `export function ${fn.name}(${signature})${returnType} {\n  ${jsBody(fn.kind, fn.params)}\n}\n`,
    },
    {
      path: `test/index.test.${ext}`,
      content: `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { ${fn.name} } from '../src/index.${ext}';\n\ntest('${fn.name} works', () => {\n  ${jsAssertion(fn.kind, fn.name)}\n});\n`,
    },
    { path: 'README.md', content: readme },
  ]
}

export function evaluateCodingCreationLedger(intent, planGraph, executionReport) {
  const files = scaffoldCodingProject(intent)
  const outputs = new Map()
  for (const task of planGraph?.tasks || []) {
    const execution = executionReport?.tasks?.find((t) => t.taskId === task.id)
    if (execution && ['verified', 'executed', 'complete'].includes(execution.status)) {
      outputs.set(task.id, execution.output)
    }
  }
  const missing = []
  const written = []
  files.forEach((file, index) => {
    const output = outputs.get(`create-file-${index + 1}`)
    if (output?.path === `${intent.projectName}/${file.path}` && output.url) {
      written.push({ ...file, output })
    } else {
      missing.push(`${intent.projectName}/${file.path}`)
    }
  })
  const check = outputs.get('run-project-test')
  const testPassed = Boolean(check?.passed && check.ran > 0)
  if (intent.runTest && !testPassed) missing.push('passing test run')
  return { complete: missing.length === 0, missing, written, check: check || null, testPassed }
}

export function renderCodingCreationReply(intent, ledger) {
  if (!ledger?.written?.length) return null
  const lines = [
    ledger.complete
      ? `Created **${intent.projectName}** and the test passed.`
      : `Partial — created **${intent.projectName}**, but not every step is verified yet. Still missing: ${ledger.missing.join(', ')}.`,
    '',
    'Files:',
  ]
  for (const file of ledger.written) {
    const fence = file.path.endsWith('.py') ? 'python'
      : file.path.endsWith('.ts') ? 'typescript'
      : file.path.endsWith('.json') ? 'json'
      : file.path.endsWith('.md') ? 'markdown' : 'javascript'
    lines.push(
      '',
      `**${intent.projectName}/${file.path}** — [Download](${file.output.url})`,
      '',
      `\`\`\`${fence}`,
      file.content.trimEnd(),
      '```',
    )
  }
  if (ledger.check) {
    const testCheck = ledger.check.checks?.find((entry) => entry.name === 'test')
    lines.push(
      '',
      ledger.testPassed
        ? `Test result: **passed**${ledger.check.road ? ` (${ledger.check.road})` : ''}.`
        : `Test result: **not passed**${testCheck?.log ? ` — ${String(testCheck.log).trim().split('\n').slice(-3).join(' ')}` : ''}.`,
    )
  }
  return lines.join('\n')
}

export function codingFunctionCode(language, fn) {
  if (language === 'python') return `def ${fn.name}(${fn.params.join(', ')}):\n    ${pyBody(fn.kind, fn.params)}\n`
  const types = language === 'typescript' ? tsTypes(fn.kind, fn.params) : null
  const signature = types ? types.signature : fn.params.join(', ')
  const returnType = types ? `: ${types.returnType}` : ''
  return `export function ${fn.name}(${signature})${returnType} {\n  ${jsBody(fn.kind, fn.params)}\n}\n`
}
export function codingAssertion(language, fn) {
  return language === 'python' ? pyAssertion(fn.kind, fn.name) : jsAssertion(fn.kind, fn.name)
}

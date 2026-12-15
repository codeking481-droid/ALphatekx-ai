const TASK_OUTPUT_REFERENCE = /^\{\{task-output:([a-z][a-z0-9_-]{0,63})#((?:\/(?:[^~/]|~[01])*)*)\}\}$/i
const TASK_OUTPUT_MARKER = '{{task-output:'

export function collectTaskOutputReferences(value, targetPath = [], references = []) {
  if (typeof value === 'string') {
    if (value.includes(TASK_OUTPUT_MARKER)) {
      const reference = parseTaskOutputReference(value)
      references.push({ ...reference, targetPath })
    }
    return references
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectTaskOutputReferences(item, [...targetPath, String(index)], references))
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      collectTaskOutputReferences(item, [...targetPath, key], references)
    }
  }
  return references
}

export function resolveTaskOutputReferences(value, { dependencyOutputs = {}, dependencies = [] } = {}) {
  const allowedDependencies = new Set(dependencies)
  function resolve(item) {
    if (typeof item === 'string' && item.includes(TASK_OUTPUT_MARKER)) {
      const reference = parseTaskOutputReference(item)
      if (!allowedDependencies.has(reference.taskId)) {
        throw new Error(`Tool input references task "${reference.taskId}", which is not a declared dependency.`)
      }
      if (!Object.hasOwn(dependencyOutputs, reference.taskId)) {
        throw new Error(`Tool input dependency "${reference.taskId}" has no verified output.`)
      }
      return readJsonPointer(dependencyOutputs[reference.taskId], reference.pointer, reference.taskId)
    }
    if (Array.isArray(item)) return item.map(resolve)
    if (isPlainObject(item)) return Object.fromEntries(
      Object.entries(item).map(([key, nested]) => [key, resolve(nested)]),
    )
    return item
  }
  return resolve(value)
}

function parseTaskOutputReference(value) {
  const match = TASK_OUTPUT_REFERENCE.exec(value)
  if (!match) {
    throw new Error('Task-output references must occupy a complete tool-input value and use a valid JSON Pointer.')
  }
  return { taskId: match[1], pointer: match[2] }
}

function readJsonPointer(value, pointer, taskId) {
  if (!pointer) return value
  let current = value
  for (const encodedSegment of pointer.slice(1).split('/')) {
    const segment = encodedSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= current.length) {
        throw new Error(`Tool input reference from task "${taskId}" points to a missing value.`)
      }
      current = current[Number(segment)]
    } else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment]
    } else {
      throw new Error(`Tool input reference from task "${taskId}" points to a missing value.`)
    }
  }
  return current
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// Planners sometimes embed a malformed {{task-output:...}} marker in
// prose. That must not fail the whole job: strip malformed markers,
// keep exact whole-value references for validation/resolution.
export function sanitizeMalformedTaskOutputReferences(value) {
  if (typeof value === 'string') {
    if (!value.includes(TASK_OUTPUT_MARKER) || TASK_OUTPUT_REFERENCE.test(value)) return value
    return value.replace(/\{\{task-output:[^}]*\}\}/gi, '').replace(/\s{2,}/g, ' ').trim()
  }
  if (Array.isArray(value)) return value.map(sanitizeMalformedTaskOutputReferences)
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeMalformedTaskOutputReferences(v)]))
  }
  return value
}

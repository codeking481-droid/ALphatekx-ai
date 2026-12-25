const TYPES = new Set(['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'])

// Practical JSON Schema subset covering what real MCP servers emit:
// type unions, anyOf/oneOf/allOf/not, const/enum, pattern/format,
// numeric bounds incl. exclusive + multipleOf, array bounds/prefixItems/
// contains/uniqueItems, object required/properties/patternProperties/
// additionalProperties/min-maxProperties. Unknown keywords are ignored
// (per spec) instead of rejecting the whole tool call.
export function validateJsonSchema(schema, value, path = '$', depth = 0) {
  if (depth > 32) return [`${path}: schema nesting limit exceeded`]
  if (schema === true || schema === undefined) return []
  if (schema === false) return [`${path}: value is not allowed`]
  if (!isPlainObject(schema)) return [`${path}: schema must be an object`]

  const errors = []

  if (Object.hasOwn(schema, 'const') && !isDeepEqual(schema.const, value)) {
    errors.push(`${path}: value does not equal the required constant`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => isDeepEqual(item, value))) {
    errors.push(`${path}: value is not an allowed enum member`)
  }

  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) errors.push(...validateJsonSchema(sub, value, path, depth + 1))
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) {
    const ok = schema.anyOf.some((sub) => validateJsonSchema(sub, value, path, depth + 1).length === 0)
    if (!ok) errors.push(`${path}: value does not match any allowed schema (anyOf)`)
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) {
    const matches = schema.oneOf.filter((sub) => validateJsonSchema(sub, value, path, depth + 1).length === 0).length
    if (matches !== 1) errors.push(`${path}: value must match exactly one allowed schema (oneOf)`)
  }
  if (schema.not !== undefined && validateJsonSchema(schema.not, value, path, depth + 1).length === 0) {
    errors.push(`${path}: value matches a forbidden schema (not)`)
  }
  if (schema.if !== undefined) {
    const condition = validateJsonSchema(schema.if, value, path, depth + 1).length === 0
    if (condition && schema.then !== undefined) errors.push(...validateJsonSchema(schema.then, value, path, depth + 1))
    if (!condition && schema.else !== undefined) errors.push(...validateJsonSchema(schema.else, value, path, depth + 1))
  }

  const types = schema.type === undefined ? null
    : Array.isArray(schema.type) ? schema.type.filter((t) => TYPES.has(t))
    : TYPES.has(schema.type) ? [schema.type] : null
  if (schema.type !== undefined && (!types || !types.length)) {
    return [...errors, `${path}: schema type is unsupported`]
  }
  if (types && !types.some((type) => matchesType(type, value))) {
    return [...errors, `${path}: expected ${types.join(' or ')}`]
  }
  const effectiveType = types?.find((type) => matchesType(type, value)) || inferType(value)

  if (effectiveType === 'object' && isPlainObject(value)) {
    errors.push(...validateObject(schema, value, path, depth))
  } else if (effectiveType === 'array' && Array.isArray(value)) {
    errors.push(...validateArray(schema, value, path, depth))
  } else if (effectiveType === 'string' && typeof value === 'string') {
    errors.push(...validateString(schema, value, path))
  } else if ((effectiveType === 'number' || effectiveType === 'integer') && typeof value === 'number') {
    errors.push(...validateNumber(schema, value, path))
  }
  return errors
}

function validateObject(schema, value, path, depth) {
  const errors = []
  const properties = schema.properties === undefined ? {} : schema.properties
  if (!isPlainObject(properties)) return [`${path}: schema properties must be an object`]
  const required = schema.required === undefined ? [] : schema.required
  if (!Array.isArray(required) || required.some((key) => typeof key !== 'string')) {
    return [`${path}: schema required must be a string array`]
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: required property is missing`)
  }
  if (Number.isInteger(schema.minProperties) && Object.keys(value).length < schema.minProperties) {
    errors.push(`${path}: object has too few properties`)
  }
  if (Number.isInteger(schema.maxProperties) && Object.keys(value).length > schema.maxProperties) {
    errors.push(`${path}: object has too many properties`)
  }
  const patternProps = []
  if (isPlainObject(schema.patternProperties)) {
    for (const [pattern, sub] of Object.entries(schema.patternProperties)) {
      const regex = safeRegExp(pattern)
      if (regex) patternProps.push([regex, sub])
    }
  }
  for (const [key, item] of Object.entries(value)) {
    if (Object.hasOwn(properties, key)) {
      errors.push(...validateJsonSchema(properties[key], item, `${path}.${key}`, depth + 1))
      continue
    }
    const matched = patternProps.filter(([regex]) => regex.test(key))
    if (matched.length) {
      for (const [, sub] of matched) errors.push(...validateJsonSchema(sub, item, `${path}.${key}`, depth + 1))
    } else if (schema.additionalProperties === false) {
      errors.push(`${path}.${key}: additional property is not allowed`)
    } else if (isPlainObject(schema.additionalProperties) || typeof schema.additionalProperties === 'boolean') {
      errors.push(...validateJsonSchema(schema.additionalProperties, item, `${path}.${key}`, depth + 1))
    }
  }
  if (isPlainObject(schema.dependentRequired)) {
    for (const [key, deps] of Object.entries(schema.dependentRequired)) {
      if (Object.hasOwn(value, key) && Array.isArray(deps)) {
        for (const dep of deps) {
          if (!Object.hasOwn(value, dep)) errors.push(`${path}.${dep}: required property is missing (depends on ${key})`)
        }
      }
    }
  }
  return errors
}

function validateArray(schema, value, path, depth) {
  const errors = []
  if (Number.isInteger(schema.minItems) && value.length < schema.minItems) errors.push(`${path}: array has too few items`)
  if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) errors.push(`${path}: array has too many items`)
  if (schema.uniqueItems === true) {
    const seen = new Set(value.map((item) => JSON.stringify(item)))
    if (seen.size !== value.length) errors.push(`${path}: array items must be unique`)
  }
  const prefix = Array.isArray(schema.prefixItems) ? schema.prefixItems : []
  prefix.forEach((sub, index) => {
    if (index < value.length) errors.push(...validateJsonSchema(sub, value[index], `${path}[${index}]`, depth + 1))
  })
  if (schema.items !== undefined) {
    value.forEach((item, index) => {
      if (index >= prefix.length) errors.push(...validateJsonSchema(schema.items, item, `${path}[${index}]`, depth + 1))
    })
  }
  if (schema.contains !== undefined) {
    const ok = value.some((item) => validateJsonSchema(schema.contains, item, path, depth + 1).length === 0)
    if (!ok) errors.push(`${path}: array does not contain a matching item`)
  }
  return errors
}

function validateString(schema, value, path) {
  const errors = []
  if (Number.isInteger(schema.minLength) && value.length < schema.minLength) errors.push(`${path}: string is too short`)
  if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) errors.push(`${path}: string is too long`)
  if (typeof schema.pattern === 'string') {
    const regex = safeRegExp(schema.pattern)
    if (regex && !regex.test(value)) errors.push(`${path}: string does not match pattern ${schema.pattern}`)
  }
  if (typeof schema.format === 'string' && !matchesFormat(schema.format, value)) {
    errors.push(`${path}: string is not a valid ${schema.format}`)
  }
  return errors
}

function validateNumber(schema, value, path) {
  const errors = []
  if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${path}: number is below minimum`)
  if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${path}: number is above maximum`)
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) errors.push(`${path}: number must be above ${schema.exclusiveMinimum}`)
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) errors.push(`${path}: number must be below ${schema.exclusiveMaximum}`)
  if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
    const quotient = value / schema.multipleOf
    if (Math.abs(quotient - Math.round(quotient)) > 1e-9) errors.push(`${path}: number is not a multiple of ${schema.multipleOf}`)
  }
  return errors
}

function matchesFormat(format, value) {
  switch (format) {
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    case 'uri':
    case 'url': try { new URL(value); return true } catch { return false }
    case 'uuid': return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
    case 'date-time': return !Number.isNaN(Date.parse(value)) && /T\d{2}:\d{2}/.test(value)
    case 'time': return /^\d{2}:\d{2}(:\d{2})?/.test(value)
    case 'ipv4': return /^(\d{1,3}\.){3}\d{1,3}$/.test(value)
    case 'hostname': return /^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(value)
    default: return true // unknown formats are annotations, not failures
  }
}

function safeRegExp(pattern) {
  if (typeof pattern !== 'string' || pattern.length > 512) return null
  try { return new RegExp(pattern) } catch { return null }
}

function inferType(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (Number.isInteger(value)) return 'integer'
  return typeof value
}

function matchesType(type, value) {
  switch (type) {
    case 'array': return Array.isArray(value)
    case 'boolean': return typeof value === 'boolean'
    case 'integer': return Number.isInteger(value)
    case 'null': return value === null
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'object': return isPlainObject(value)
    case 'string': return typeof value === 'string'
    default: return false
  }
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isDeepEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

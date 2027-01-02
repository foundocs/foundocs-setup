// Read-only subset of JavaScript, kept in sync with the Cloud interpreter.
import { parse } from 'acorn'

export class ReadProgramError extends Error {}

function fail(message) {
  throw new ReadProgramError(message)
}

function keyOf(node, computed = false) {
  const key = !computed && node?.type === 'Identifier' ? node.name : node?.type === 'Literal' ? node.value : null
  if (typeof key !== 'string' && typeof key !== 'number') fail('Use a static property name or index.')
  const name = String(key)
  if (name === 'prototype' || Object.hasOwn(Object.prototype, name)) fail('Prototype access is forbidden.')
  return name
}

function compare(operator, a, b) {
  if (operator === '===') return a === b
  if (operator === '!==') return a !== b
  if (!(typeof a === 'string' && typeof b === 'string' || typeof a === 'number' && typeof b === 'number')) {
    fail('Ordering requires two numbers or two strings.')
  }
  if (operator === '<') return a < b
  if (operator === '<=') return a <= b
  if (operator === '>') return a > b
  return a >= b
}

// Charge each new collection by its expanded JSON tree, including shared subtrees.
// This bounds repeated references before any tool or transport serializes them.
class Interpreter {
  steps = 50_000
  characters = 1_048_576

  spend(characters = 0) {
    this.characters -= characters
    if (--this.steps < 0 || this.characters < 0) fail('Read program work limit exceeded.')
  }

  checked(value, depth = 0) {
    if (depth > 32) fail('JSON nesting limit exceeded.')
    this.spend(typeof value === 'string' ? value.length : 0)
    if (value === null || typeof value === 'boolean' || typeof value === 'string'
      || typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value !== 'object') fail('Expected JSON data.')
    const array = Array.isArray(value)
    const prototype = Object.getPrototypeOf(value)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
      fail('Expected plain JSON data.')
    }
    const keys = Reflect.ownKeys(value)
    if (array && keys.length !== value.length + 1) fail('Expected a dense JSON array.')
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue
      if (typeof key !== 'string' || array && key !== String(index)) fail('Invalid JSON key.')
      const field = Object.getOwnPropertyDescriptor(value, key)
      if (!field?.enumerable || !('value' in field)) fail('Expected a JSON data property.')
      this.spend(key.length)
      this.checked(field.value, depth + 1)
    }
    return value
  }

  // Build a plan for every branch before the first read. Only our own evaluators
  // execute. Identifiers are lexical slots and callbacks cannot perform I/O.
  expression(node, names, depth = 0) {
    if (!node || depth > 32) fail('Missing or deeply nested expression.')
    const child = (part) => this.expression(part, names, depth + 1)
    const evaluate = (run) => scope => {
      this.spend()
      return run(scope)
    }
    switch (node.type) {
      case 'Literal': {
        if (node.regex) fail('Regular expressions are unsupported.')
        const literal = this.checked(node.value)
        return evaluate(() => literal)
      }
      case 'Identifier': {
        const slot = names.lastIndexOf(node.name)
        if (slot < 0) fail('Unknown variable.')
        return evaluate(scope => scope[slot])
      }
      case 'ArrayExpression': {
        const items = node.elements.map(child)
        return evaluate(scope => this.checked(items.map(item => item(scope))))
      }
      case 'ObjectExpression': {
        const entries = node.properties.map(property => {
          if (property.type !== 'Property' || property.kind !== 'init' || property.method || property.computed) {
            fail('Use plain object fields.')
          }
          return [keyOf(property.key), child(property.value)]
        })
        return evaluate(scope => this.checked(Object.fromEntries(entries.map(([key, get]) => [key, get(scope)]))))
      }
      case 'MemberExpression': {
        const target = child(node.object), key = keyOf(node.property, node.computed)
        return evaluate(scope => {
          const value = target(scope)
          if (value === null || typeof value !== 'object' && typeof value !== 'string') fail('Invalid property access.')
          return Object.getOwnPropertyDescriptor(value, key)?.value ?? null
        })
      }
      case 'UnaryExpression': {
        const argument = child(node.argument)
        if (node.operator === '!') return evaluate(scope => !argument(scope))
        if (node.operator !== '-') fail('Unsupported unary operator.')
        return evaluate(scope => {
          const value = argument(scope)
          if (typeof value !== 'number') fail('Negation requires a number.')
          return -value
        })
      }
      case 'BinaryExpression': {
        if (!['===', '!==', '<', '<=', '>', '>='].includes(node.operator)) fail('Unsupported comparison.')
        const left = child(node.left), right = child(node.right)
        return evaluate(scope => {
          const a = left(scope), b = right(scope)
          this.spend((typeof a === 'string' ? a.length : 0) + (typeof b === 'string' ? b.length : 0))
          return compare(node.operator, a, b)
        })
      }
      case 'LogicalExpression': {
        const left = child(node.left), right = child(node.right)
        if (node.operator === '&&') return evaluate(scope => left(scope) && right(scope))
        if (node.operator === '||') return evaluate(scope => left(scope) || right(scope))
        return evaluate(scope => left(scope) ?? right(scope))
      }
      case 'ConditionalExpression': {
        const test = child(node.test), yes = child(node.consequent), no = child(node.alternate)
        return evaluate(scope => test(scope) ? yes(scope) : no(scope))
      }
      case 'CallExpression': {
        const { callee, arguments: args } = node
        if (callee.type !== 'MemberExpression' || callee.computed) fail('Expected an array operation.')
        const method = keyOf(callee.property), target = child(callee.object)
        const array = (scope) => {
          const value = target(scope)
          if (!Array.isArray(value)) fail('Expected an array.')
          return value
        }
        if (method === 'slice' && args.length <= 2) {
          const bounds = args.map(child)
          return evaluate(scope => this.checked(array(scope).slice(...bounds.map(get => {
            const value = get(scope)
            if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail('Expected an integer slice bound.')
            return value
          }))))
        }
        const [fn] = args
        if ((method !== 'map' && method !== 'filter') || args.length !== 1 || fn?.type !== 'ArrowFunctionExpression'
          || fn.async || fn.params.length !== 1 || fn.params[0]?.type !== 'Identifier'
          || fn.params[0].name === 'fd' || fn.body.type === 'BlockStatement') {
          fail('Use map or filter with a single-parameter arrow expression, or slice.')
        }
        const body = this.expression(fn.body, [...names, fn.params[0].name], depth + 1)
        return evaluate(scope => {
          const items = array(scope), visit = (item) => body([...scope, item])
          return this.checked(method === 'map' ? items.map(visit) : items.filter(visit))
        })
      }
      default: fail('Unsupported expression.')
    }
  }
}

function parseProgram(code) {
  if (Buffer.byteLength(code) > 8192) fail('Read program exceeds 8192 bytes.')
  try {
    return parse(code, { ecmaVersion: 2022, sourceType: 'module', allowReturnOutsideFunction: true }).body
  } catch {
    fail('Invalid read program syntax.')
  }
}

export async function runReadProgram(code, read, allowed) {
  const statements = parseProgram(code)
  if (!statements.length || statements.length > 32) fail('Use 1 to 32 statements, ending with return.')
  const interpreter = new Interpreter()
  const names = []
  let reads = 0
  const plan = statements.map((statement, index) => {
    let value, name
    if (index === statements.length - 1) {
      if (statement.type !== 'ReturnStatement' || !statement.argument) fail('End with return and a JSON result.')
      value = statement.argument
    } else {
      if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const' || statement.declarations.length !== 1) {
        fail('Only single const bindings are allowed before return.')
      }
      const [binding] = statement.declarations
      if (binding?.id.type !== 'Identifier' || binding.id.name === 'fd' || !binding.init) fail('Invalid const binding.')
      name = binding.id.name
      value = binding.init
    }

    let tool
    if (value.type === 'AwaitExpression') {
      const call = value.argument
      if (call.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || call.callee.computed
        || call.callee.object.type !== 'Identifier' || call.callee.object.name !== 'fd'
        || call.arguments.length !== 1 || call.arguments[0]?.type === 'SpreadElement') {
        fail('Use await fd.tool({ ... }) as a const initializer or return value.')
      }
      if (++reads > 8) fail('At most 8 reads are allowed.')
      tool = keyOf(call.callee.property)
      if (!allowed.includes(tool)) fail('Use an allowed document read.')
      value = call.arguments[0]
    }
    const get = interpreter.expression(value, names)
    if (name) names.push(name)
    return { tool, get }
  })

  if (!reads) fail('Include a project read.')
  const scope = []
  for (const { tool, get } of plan) {
    const value = get(scope)
    if (tool === undefined) scope.push(value)
    else {
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Read arguments must be an object.')
      scope.push(interpreter.checked(await read(tool, value)))
    }
  }
  return scope.at(-1)
}

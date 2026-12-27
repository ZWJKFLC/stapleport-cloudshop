import { requireThat } from './basic.js'

const valid = (ok) => requireThat(ok, 400, 'invalid_fields')
const accepted = (ok) => requireThat(ok, 400, 'invalid_answer')
const credential = /[a-f\d]{64}|VIP-[a-f\d]{20}|dj_[a-f\d]{32}|\b\d{5,16}:[a-z\d_-]{20,}/i
const unsafe = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u

function label(value, max) {
  valid(typeof value === 'string')
  const clean = value.trim().normalize('NFC')
  valid(clean.length > 0 && clean.length <= max && !unsafe.test(clean) && !credential.test(clean))
  return clean
}

function field(data) {
  valid(data && typeof data === 'object' && !Array.isArray(data))
  const { type, required, options } = data
  valid(['text', 'textarea', 'select'].includes(type) && typeof required === 'boolean')
  const result = { label: label(data.label, 48), type, required }
  valid(Object.keys(data).length === (type === 'select' ? 4 : 3))
  if (type === 'select') {
    valid(Array.isArray(options) && options.length >= 2 && options.length <= 10)
    result.options = options.map((value) => label(value, 32))
    valid(new Set(result.options).size === options.length)
  }
  return result
}

export function manualFields(input, current, prompt) {
  if (input === undefined) {
    valid(!prompt || !current)
    return current ?? null
  }
  valid(Array.isArray(input) && input.length <= 5)
  if (!input.length) return null
  valid(!prompt)
  const fields = input.map(field)
  valid(new Set(fields.map((f) => f.label)).size === fields.length)
  return JSON.stringify(fields)
}

export function answersInput(data, basket) {
  if (data.answers === undefined) return null
  accepted(!basket && data.answer === undefined && data.version != null && Array.isArray(data.answers))
  accepted(data.answers.length > 0 && data.answers.length <= 5)
  return data.answers.map((value) => {
    accepted(typeof value === 'string')
    const answer = value.trim().replace(/\r\n?/g, '\n')
    accepted(answer.length <= 240 && !credential.test(answer) && !unsafe.test(answer.replaceAll('\n', '')))
    return answer
  })
}

export function manualAnswer(product, terms) {
  const { answer, answers } = terms
  if (!product.fields) {
    accepted(!answers && !!answer === !!product.prompt && !credential.test(answer))
    return answer
  }
  const fields = JSON.parse(product.fields)
  accepted(answers && fields.length === answers.length)
  fields.forEach(({ required, type, options }, i) => {
    const value = answers[i]
    accepted(!required || value)
    if (type === 'text') accepted(!value.includes('\n') && value.length <= 80)
    if (type === 'select') accepted(!value || options.includes(value))
  })
  return JSON.stringify(answers)
}

export function structuredAnswers(schema, answer) {
  const fields = JSON.parse(schema)
  const values = JSON.parse(answer)
  requireThat(Array.isArray(values) && fields.length === values.length, 503, 'unavailable')
  return fields.map(({ label }, i) => ({ label, value: values[i] }))
}

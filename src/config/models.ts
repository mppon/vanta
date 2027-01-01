import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Type, type Static } from 'typebox'
import Schema from 'typebox/schema'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_RESERVE_TOKENS,
  REASONING_EFFORTS,
  type ReasoningEffort
} from '../../packages/agent/client'

/** 单条模型配置的结构定义。 */
const modelSchema = Type.Object({
  id: Type.String({ pattern: '\\S' }),
  protocol: Type.Union([Type.Literal('openai-responses'), Type.Literal('anthropic-messages')]),
  model: Type.String({ pattern: '\\S' }),
  apiKey: Type.String({ pattern: '\\S' }),
  baseURL: Type.Optional(Type.String()),
  contextWindow: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  maxOutputTokens: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  reserveTokens: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  reasoningEffort: Type.Optional(Type.Unsafe<ReasoningEffort>({ type: 'string', enum: [...REASONING_EFFORTS] })),
  selected: Type.Optional(Type.Boolean())
})
const modelValidator = Schema.Compile(modelSchema)

type ModelEntry = Static<typeof modelSchema>

/** 无法使用的配置条目，携带字段定位信息供界面排查。 */
interface InvalidModelEntry {
  index: number
  field?: string
  message: string
}

interface LoadedModelConfig {
  models: ModelEntry[]
  selectedId?: string
  invalid: InvalidModelEntry[]
}

const TEMPLATE: { models: ModelEntry[] } = {
  models: [{
    id: 'my-model',
    protocol: 'openai-responses',
    model: '',
    apiKey: '',
    baseURL: '',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    reserveTokens: DEFAULT_RESERVE_TOKENS,
    reasoningEffort: DEFAULT_REASONING_EFFORT
  }]
}

/** 将 JSON Pointer 转为用户可定位的字段名，不输出配置值或密钥。 */
function fieldName(pointer: string): string {
  return pointer.split('/').slice(1).reduce((path, segment) =>
    /^\d+$/.test(segment) ? `${path}[${segment}]` : `${path}${path ? '.' : ''}${segment}`, '')
}

/** 校验单条模型配置，返回带字段定位的错误而不抛出，便于跳过无效条目。 */
function validateEntry(value: unknown, index: number, path: string): InvalidModelEntry | undefined {
  if (modelValidator.Check(value)) return undefined
  const [, errors] = modelValidator.Errors(value)
  const error = errors[0]
  const required = error?.keyword === 'required'
    ? (error.params as { requiredProperties: string[] }).requiredProperties[0]
    : undefined
  const field = [fieldName(error?.instancePath ?? ''), required].filter(Boolean).join('.')
  const target = `models[${index}]${field ? `.${field}` : ''}`
  return {
    index,
    field: field || undefined,
    message: error?.keyword === 'pattern'
      ? `${target} in ${path} is empty.`
      : `Invalid ${target} in ${path}.`
  }
}

/** 用户级模型配置不依赖项目工作目录。 */
class ModelConfigStore {
  constructor(public readonly path = join(homedir(), '.vanta', 'agent', 'models.json')) { }

  /** 首次启动只写模板；已有空列表则交给启动入口提示用户。 */
  public load(): LoadedModelConfig {
    if (!existsSync(this.path)) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      try {
        writeFileSync(this.path, `${JSON.stringify(TEMPLATE, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
        return { models: [], invalid: [] }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const entries = this.readEntries()
    const { valid, invalid } = this.collectEntries(entries)
    const selectedId = this.normalize(entries, valid)
    return { models: valid, selectedId: selectedId ?? valid[0]?.id, invalid }
  }

  /** 切换时重新读取配置，避免覆盖运行期间手动编辑的其他字段。 */
  public select(id: string): void {
    const entries = this.readEntries()
    const { valid } = this.collectEntries(entries)
    if (!valid.some(model => model.id === id)) {
      throw new Error(`Model "${id}" no longer exists in ${this.path}.`)
    }
    for (const model of valid) {
      if (model.id === id) model.selected = true
      else delete model.selected
    }
    this.save(entries)
  }

  /** 读取配置文件并保留原始条目，未改动和无效条目都不丢弃。 */
  private readEntries(): unknown[] {
    let value: unknown
    try {
      value = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code) throw error
      throw new Error(`Invalid JSON in ${this.path}.`)
    }
    const models = value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { models?: unknown }).models
      : undefined
    if (!Array.isArray(models)) throw new Error(`Invalid models in ${this.path}.`)
    return models
  }

  /** 逐条校验原始条目，跳过无效项并记录字段级错误，同时保证 id 不重复。 */
  private collectEntries(entries: readonly unknown[]): { valid: ModelEntry[], invalid: InvalidModelEntry[] } {
    const valid: ModelEntry[] = []
    const invalid: InvalidModelEntry[] = []
    const ids = new Set<string>()
    for (const [index, entry] of entries.entries()) {
      const error = validateEntry(entry, index, this.path)
      if (error) {
        invalid.push(error)
        continue
      }
      const model = entry as ModelEntry
      if (ids.has(model.id)) {
        invalid.push({ index, field: 'id', message: `Duplicate models[${index}].id in ${this.path}.` })
        continue
      }
      ids.add(model.id)
      valid.push(model)
    }
    return { valid, invalid }
  }

  /** 只保留第一个有效选中项，并清理其余有效条目上的选中标记。 */
  private normalize(entries: unknown[], valid: readonly ModelEntry[]): string | undefined {
    let selectedId: string | undefined
    let changed = false
    for (const model of valid) {
      if (model.selected === true && !selectedId) {
        selectedId = model.id
      } else if ('selected' in model) {
        delete model.selected
        changed = true
      }
    }
    if (changed) this.save(entries)
    return selectedId
  }

  /** 同目录原子替换，避免写入中断损坏原配置。 */
  private save(entries: readonly unknown[]): void {
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify({ models: entries }, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
      renameSync(temporary, this.path)
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary)
    }
  }
}

export {
  ModelConfigStore,
  type InvalidModelEntry,
  type LoadedModelConfig,
  type ModelEntry
}

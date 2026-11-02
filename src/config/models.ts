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

/** 配置结构在一处声明 */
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
const configSchema = Type.Object({ models: Type.Array(modelSchema) })
const validator = Schema.Compile(configSchema)

type ModelConfig = Static<typeof configSchema>
const TEMPLATE: ModelConfig = {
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

/** 结构交给 schema 校验，跨条目唯一性单独处理。 */
function validateConfig(value: unknown, path: string): ModelConfig {
  if (!validator.Check(value)) {
    const [, errors] = validator.Errors(value)
    const error = errors[0]
    const required = error?.keyword === 'required'
      ? (error.params as { requiredProperties: string[] }).requiredProperties[0]
      : undefined
    const field = [fieldName(error?.instancePath ?? ''), required].filter(Boolean).join('.')
    throw new Error(`Invalid ${field || 'models'} in ${path}.`)
  }
  const ids = new Set<string>()
  for (const [index, model] of value.models.entries()) {
    if (ids.has(model.id)) throw new Error(`Duplicate models[${index}].id in ${path}.`)
    ids.add(model.id)
  }
  return value
}

/** 用户级模型配置不依赖项目工作目录。 */
class ModelConfigStore {
  constructor(public readonly path = join(homedir(), '.vanta', 'agent', 'models.json')) { }

  /** 首次启动只写模板；已有空列表则交给启动入口提示用户。 */
  public load(): { models: ModelConfig['models'], selectedId?: string } {
    if (!existsSync(this.path)) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      try {
        writeFileSync(this.path, `${JSON.stringify(TEMPLATE, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
        return { models: [] }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const config = this.readConfig()
    const selectedId = this.normalize(config)
    return { models: config.models, selectedId: selectedId ?? config.models[0]?.id }
  }

  /** 切换时重新读取配置，避免覆盖运行期间手动编辑的其他字段。 */
  public select(id: string): void {
    const config = this.readConfig()
    if (!config.models.some(model => model.id === id)) {
      throw new Error(`Model "${id}" no longer exists in ${this.path}.`)
    }
    for (const model of config.models) {
      if (model.id === id) model.selected = true
      else delete model.selected
    }
    this.save(config)
  }

  private readConfig(): ModelConfig {
    let value: unknown
    try {
      value = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code) throw error
      throw new Error(`Invalid JSON in ${this.path}.`)
    }
    return validateConfig(value, this.path)
  }

  /** 只保留第一个选中项，移除其余选中标记。 */
  private normalize(config: ModelConfig): string | undefined {
    let selectedId: string | undefined
    let changed = false
    for (const model of config.models) {
      if (model.selected === true && !selectedId) {
        selectedId = model.id
      } else if ('selected' in model) {
        delete model.selected
        changed = true
      }
    }
    if (changed) this.save(config)
    return selectedId
  }

  /** 同目录原子替换，避免写入中断损坏原配置。 */
  private save(config: ModelConfig): void {
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
      renameSync(temporary, this.path)
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary)
    }
  }
}

export { ModelConfigStore }

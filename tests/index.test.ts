import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, test } from 'node:test'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AnthropicClient } from '../packages/agent/client/anthropic-client'
import type { AgentMessage } from '../packages/agent/types'
import { ToolManage } from '../packages/tool'
import { BaseTool } from '../packages/tool/base'
import { EditFileTool } from '../packages/tool/edit'
import { FindTool } from '../packages/tool/find'
import { GrepTool } from '../packages/tool/grep'
import { LsTool } from '../packages/tool/ls'
import { ReadFileTool } from '../packages/tool/read'
import { WriteFileTool } from '../packages/tool/write'

let sandboxRoot = ''
let workspaceRoot = ''

before(async () => {
  sandboxRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vanta-read-test-'))
  workspaceRoot = path.join(sandboxRoot, 'workspace')
  await fs.mkdir(workspaceRoot)
})

after(async () => {
  await fs.rm(sandboxRoot, { recursive: true, force: true })
})

test('reads a bounded line range and returns a continuation cursor', async () => {
  await fs.writeFile(path.join(workspaceRoot, 'sample.txt'), 'alpha\nbravo\ncharlie\ndelta\n')
  const tool = new ReadFileTool({ workspaceRoot })

  const result = await tool.execute({ path: 'sample.txt', start_line: 2, limit: 2 })

  assert.equal(result.success, true)
  assert.match(result.content, /2: bravo\n3: charlie/)
  assert.equal(result.metadata?.truncated, true)
  assert.equal(result.metadata?.next_start_line, 4)
})

test('rejects lexical and symlink escapes from the workspace', async () => {
  const outsideFile = path.join(sandboxRoot, 'secret.txt')
  await fs.writeFile(outsideFile, 'secret')
  await fs.symlink(outsideFile, path.join(workspaceRoot, 'secret-link'))
  const tool = new ReadFileTool({ workspaceRoot })

  const lexicalEscape = await tool.execute({ path: '../secret.txt' })
  const symlinkEscape = await tool.execute({ path: 'secret-link' })

  assert.equal(lexicalEscape.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(symlinkEscape.error?.code, 'OUTSIDE_WORKSPACE')
})

test('rejects oversized and binary files with stable errors', async () => {
  await fs.writeFile(path.join(workspaceRoot, 'large.txt'), '123456789')
  await fs.writeFile(path.join(workspaceRoot, 'binary.bin'), Buffer.from([0, 1, 2, 3]))

  const sizeLimitedTool = new ReadFileTool({ workspaceRoot, maxFileBytes: 8 })
  const normalTool = new ReadFileTool({ workspaceRoot })
  const tooLarge = await sizeLimitedTool.execute({ path: 'large.txt' })
  const binary = await normalTool.execute({ path: 'binary.bin' })

  assert.equal(tooLarge.error?.code, 'FILE_TOO_LARGE')
  assert.equal(binary.error?.code, 'BINARY_FILE')
})

test('bounds a single long line without returning the same cursor', async () => {
  await fs.writeFile(path.join(workspaceRoot, 'minified.js'), 'x'.repeat(8_000))
  const tool = new ReadFileTool({ workspaceRoot, maxOutputBytes: 4_200 })

  const result = await tool.execute({ path: 'minified.js' })

  assert.equal(result.success, true)
  assert.equal(result.metadata?.line_truncated, true)
  assert.equal(result.metadata?.next_start_line, 2)
  assert.ok(Buffer.byteLength(result.content, 'utf8') <= 4_200)
})

test('validates runtime input and supports cancellation', async () => {
  await fs.writeFile(path.join(workspaceRoot, 'sample.txt'), 'content')
  const tool = new ReadFileTool({ workspaceRoot })
  const invalid = await tool.execute({ path: 'sample.txt', limit: 0 })
  const abortController = new AbortController()
  abortController.abort()
  const cancelled = await tool.execute(
    { path: 'sample.txt' },
    { signal: abortController.signal }
  )

  assert.equal(invalid.error?.code, 'INVALID_INPUT')
  assert.equal(cancelled.error?.code, 'READ_CANCELLED')
})

test('propagates tool failures as Anthropic tool errors', () => {
  const client = new AnthropicClient({
    apiKey: 'test-key',
    baseURL: 'http://localhost',
    model: 'test-model'
  })
  const formatter = client as unknown as {
    formatMessagesToAnthropic(messages: AgentMessage[]): {
      api_messages: Array<{ content: Array<{ is_error?: boolean }> }>
    }
  }
  const formatted = formatter.formatMessagesToAnthropic([{
    role: 'tool',
    tool_results: [{
      tool_use_id: 'tool-1',
      content: 'FILE_NOT_FOUND: The requested file does not exist.',
      is_error: true
    }]
  }])

  assert.equal(formatted.api_messages[0].content[0].is_error, true)
})

test('limits concurrent tool execution and emits an observation', async () => {
  let active = 0
  let maximumActive = 0
  class SlowTool extends BaseTool {
    readonly definition = { name: 'slow', description: 'test', input_schema: {} }
    async execute() {
      active += 1
      maximumActive = Math.max(maximumActive, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
      return { success: true, content: 'ok' }
    }
  }

  const events: Array<{ success: boolean }> = []
  const manager = new ToolManage([new SlowTool()], 1)
  await Promise.all([
    manager.execute('slow', {}, { onResult: event => events.push(event) }),
    manager.execute('slow', {}, { onResult: event => events.push(event) })
  ])

  assert.equal(maximumActive, 1)
  assert.deepEqual(events.map(event => event.success), [true, true])
})

test('creates a file atomically and returns its digest', async () => {
  const tool = new WriteFileTool({ workspaceRoot })
  const result = await tool.execute({ path: 'created.txt', content: 'hello\n' })

  assert.equal(result.success, true)
  assert.equal(result.metadata?.created, true)
  assert.equal(result.metadata?.atomic, true)
  assert.equal(await fs.readFile(path.join(workspaceRoot, 'created.txt'), 'utf8'), 'hello\n')
  assert.match(String(result.metadata?.sha256), /^[a-f0-9]{64}$/)
  const names = await fs.readdir(workspaceRoot)
  assert.equal(names.some(name => name.includes('.vanta-') && name.endsWith('.tmp')), false)
})

test('requires overwrite and detects stale content with sha256', async () => {
  const filePath = path.join(workspaceRoot, 'overwrite.txt')
  await fs.writeFile(filePath, 'before')
  await fs.chmod(filePath, 0o600)
  const tool = new WriteFileTool({ workspaceRoot })
  const existing = await tool.execute({ path: 'overwrite.txt', content: 'after' })
  const conflict = await tool.execute({
    path: 'overwrite.txt',
    content: 'after',
    overwrite: true,
    expected_sha256: '0'.repeat(64)
  })
  const currentSha256 = createHash('sha256').update('before').digest('hex')
  const updated = await tool.execute({
    path: 'overwrite.txt',
    content: 'after',
    overwrite: true,
    expected_sha256: currentSha256
  })

  assert.equal(existing.error?.code, 'ALREADY_EXISTS')
  assert.equal(conflict.error?.code, 'WRITE_CONFLICT')
  assert.equal(updated.success, true)
  assert.equal(await fs.readFile(filePath, 'utf8'), 'after')
  assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600)
})

test('serializes writes to the same path and rejects a stale concurrent update', async () => {
  const filePath = path.join(workspaceRoot, 'concurrent.txt')
  await fs.writeFile(filePath, 'base')
  const expectedSha256 = createHash('sha256').update('base').digest('hex')
  const tool = new WriteFileTool({ workspaceRoot })

  const results = await Promise.all([
    tool.execute({
      path: 'concurrent.txt',
      content: 'first',
      overwrite: true,
      expected_sha256: expectedSha256
    }),
    tool.execute({
      path: 'concurrent.txt',
      content: 'second',
      overwrite: true,
      expected_sha256: expectedSha256
    })
  ])

  assert.equal(results.filter(result => result.success).length, 1)
  assert.equal(results.filter(result => result.error?.code === 'WRITE_CONFLICT').length, 1)
  assert.ok(['first', 'second'].includes(await fs.readFile(filePath, 'utf8')))
})

test('rejects write escapes, symlink targets, Git metadata and oversized content', async () => {
  const outsideDirectory = path.join(sandboxRoot, 'outside')
  await fs.mkdir(outsideDirectory, { recursive: true })
  await fs.symlink(outsideDirectory, path.join(workspaceRoot, 'outside-link'))
  await fs.symlink(
    path.join(sandboxRoot, 'secret-write.txt'),
    path.join(workspaceRoot, 'target-link')
  )
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true })
  await fs.symlink(path.join(workspaceRoot, '.git'), path.join(workspaceRoot, 'git-alias'))
  const tool = new WriteFileTool({ workspaceRoot, maxContentBytes: 4 })

  const lexicalEscape = await tool.execute({ path: '../escape.txt', content: 'x' })
  const parentSymlinkEscape = await tool.execute({ path: 'outside-link/file.txt', content: 'x' })
  const targetSymlink = await tool.execute({
    path: 'target-link',
    content: 'x',
    overwrite: true
  })
  const gitMetadata = await tool.execute({ path: '.git/config', content: 'x' })
  const gitMetadataAlias = await tool.execute({ path: 'git-alias/config', content: 'x' })
  const oversized = await tool.execute({ path: 'large-write.txt', content: '12345' })

  assert.equal(lexicalEscape.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(parentSymlinkEscape.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(targetSymlink.error?.code, 'NOT_REGULAR_FILE')
  assert.equal(gitMetadata.error?.code, 'PROTECTED_PATH')
  assert.equal(gitMetadataAlias.error?.code, 'PROTECTED_PATH')
  assert.equal(oversized.error?.code, 'CONTENT_TOO_LARGE')
})

test('validates write input, missing parents and cancellation', async () => {
  const tool = new WriteFileTool({ workspaceRoot })
  const invalid = await tool.execute({ path: '', content: 'x' })
  const missingParent = await tool.execute({ path: 'missing/file.txt', content: 'x' })
  const abortController = new AbortController()
  abortController.abort()
  const cancelled = await tool.execute(
    { path: 'cancelled.txt', content: 'x' },
    { signal: abortController.signal }
  )

  assert.equal(invalid.error?.code, 'INVALID_INPUT')
  assert.equal(missingParent.error?.code, 'PARENT_NOT_FOUND')
  assert.equal(cancelled.error?.code, 'WRITE_CANCELLED')
})

test('edits a unique exact match and reports its range', async () => {
  const filePath = path.join(workspaceRoot, 'edit-unique.txt')
  await fs.writeFile(filePath, 'alpha\nbravo\ncharlie\n')
  const tool = new EditFileTool({ workspaceRoot })

  const result = await tool.execute({
    path: 'edit-unique.txt',
    old_text: 'bravo',
    new_text: 'BRAVO'
  })

  assert.equal(result.success, true)
  assert.equal(result.metadata?.replacement_count, 1)
  assert.deepEqual(result.metadata?.ranges, [{ start_line: 2, end_line: 2 }])
  assert.equal(await fs.readFile(filePath, 'utf8'), 'alpha\nBRAVO\ncharlie\n')
})

test('rejects ambiguous edits unless replace_all is explicit', async () => {
  const filePath = path.join(workspaceRoot, 'edit-many.txt')
  await fs.writeFile(filePath, 'value value value')
  const tool = new EditFileTool({ workspaceRoot })

  const ambiguous = await tool.execute({
    path: 'edit-many.txt',
    old_text: 'value',
    new_text: 'item'
  })
  const replaced = await tool.execute({
    path: 'edit-many.txt',
    old_text: 'value',
    new_text: 'item',
    replace_all: true
  })

  assert.equal(ambiguous.error?.code, 'AMBIGUOUS_MATCH')
  assert.equal(replaced.metadata?.replacement_count, 3)
  assert.equal(await fs.readFile(filePath, 'utf8'), 'item item item')
})

test('reports missing text and stale hashes without changing the file', async () => {
  const filePath = path.join(workspaceRoot, 'edit-conflict.txt')
  await fs.writeFile(filePath, 'original')
  const tool = new EditFileTool({ workspaceRoot })

  const missing = await tool.execute({
    path: 'edit-conflict.txt',
    old_text: 'absent',
    new_text: 'replacement'
  })
  const conflict = await tool.execute({
    path: 'edit-conflict.txt',
    old_text: 'original',
    new_text: 'replacement',
    expected_sha256: '0'.repeat(64)
  })

  assert.equal(missing.error?.code, 'TEXT_NOT_FOUND')
  assert.equal(conflict.error?.code, 'EDIT_CONFLICT')
  assert.equal(await fs.readFile(filePath, 'utf8'), 'original')
})

test('allows only one concurrent edit against the same file version', async () => {
  const filePath = path.join(workspaceRoot, 'edit-concurrent.txt')
  await fs.writeFile(filePath, 'base')
  const expectedSha256 = createHash('sha256').update('base').digest('hex')
  const tool = new EditFileTool({ workspaceRoot })

  const results = await Promise.all([
    tool.execute({
      path: 'edit-concurrent.txt',
      old_text: 'base',
      new_text: 'first',
      expected_sha256: expectedSha256
    }),
    tool.execute({
      path: 'edit-concurrent.txt',
      old_text: 'base',
      new_text: 'second',
      expected_sha256: expectedSha256
    })
  ])

  assert.equal(results.filter(result => result.success).length, 1)
  assert.equal(results.filter(result => result.error?.code === 'EDIT_CONFLICT').length, 1)
  assert.ok(['first', 'second'].includes(await fs.readFile(filePath, 'utf8')))
})

test('rejects unsafe, binary and oversized edit targets', async () => {
  const outsideFile = path.join(sandboxRoot, 'outside-edit.txt')
  await fs.writeFile(outsideFile, 'outside')
  await fs.symlink(outsideFile, path.join(workspaceRoot, 'edit-link'))
  await fs.writeFile(path.join(workspaceRoot, 'edit-binary.bin'), Buffer.from([0, 1, 2]))
  await fs.writeFile(path.join(workspaceRoot, 'edit-large.txt'), '12345')
  await fs.mkdir(path.join(workspaceRoot, '.git'), { recursive: true })
  await fs.writeFile(path.join(workspaceRoot, '.git', 'edit-config'), 'before')
  const tool = new EditFileTool({ workspaceRoot, maxFileBytes: 4 })

  const outside = await tool.execute({ path: '../outside-edit.txt', old_text: 'x', new_text: 'y' })
  const symlink = await tool.execute({ path: 'edit-link', old_text: 'x', new_text: 'y' })
  const binary = await tool.execute({ path: 'edit-binary.bin', old_text: 'x', new_text: 'y' })
  const oversized = await tool.execute({ path: 'edit-large.txt', old_text: '1', new_text: 'x' })
  const gitMetadata = await tool.execute({
    path: '.git/edit-config',
    old_text: 'before',
    new_text: 'after'
  })

  assert.equal(outside.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(symlink.error?.code, 'NOT_REGULAR_FILE')
  assert.equal(binary.error?.code, 'BINARY_FILE')
  assert.equal(oversized.error?.code, 'FILE_TOO_LARGE')
  assert.equal(gitMetadata.error?.code, 'PROTECTED_PATH')
})

test('validates edit input and supports cancellation', async () => {
  const tool = new EditFileTool({ workspaceRoot })
  const invalid = await tool.execute({ path: 'x', old_text: '', new_text: 'y' })
  const abortController = new AbortController()
  abortController.abort()
  const cancelled = await tool.execute(
    { path: 'edit-unique.txt', old_text: 'alpha', new_text: 'ALPHA' },
    { signal: abortController.signal }
  )

  assert.equal(invalid.error?.code, 'INVALID_INPUT')
  assert.equal(cancelled.error?.code, 'EDIT_CANCELLED')
})

test('grep searches regex and literal text with bounded results', async () => {
  const directory = path.join(workspaceRoot, 'grep-case')
  await fs.mkdir(directory)
  await fs.writeFile(path.join(directory, 'one.ts'), 'alpha\nTODO(12) first\nTODO(34) second\n')
  await fs.writeFile(path.join(directory, 'two.md'), 'todo(56) lower\n')
  const tool = new GrepTool({ workspaceRoot })

  const regex = await tool.execute({
    pattern: 'TODO\\([0-9]+\\)',
    path: 'grep-case',
    include: ['*.ts'],
    max_results: 1
  })
  const literal = await tool.execute({
    pattern: 'todo(56)',
    path: 'grep-case',
    literal: true,
    case_sensitive: false
  })

  assert.equal(regex.success, true)
  assert.match(regex.content, /grep-case\/one\.ts:2:1: TODO\(12\) first/)
  assert.equal(regex.metadata?.result_count, 1)
  assert.equal(regex.metadata?.truncated, true)
  assert.equal(literal.success, true)
  assert.match(literal.content, /grep-case\/two\.md:1:1: todo\(56\) lower/)
})

test('grep reports invalid patterns and a missing ripgrep dependency', async () => {
  const invalid = await new GrepTool({ workspaceRoot }).execute({ pattern: '(', path: '.' })
  const missing = await new GrepTool({
    workspaceRoot,
    rgPath: path.join(workspaceRoot, 'missing-rg')
  }).execute({ pattern: 'text' })

  assert.equal(invalid.error?.code, 'INVALID_PATTERN')
  assert.equal(missing.error?.code, 'DEPENDENCY_MISSING')
})

test('find supports safe globs, filters and traversal bounds', async () => {
  const directory = path.join(workspaceRoot, 'find-case')
  await fs.mkdir(path.join(directory, 'src', 'nested'), { recursive: true })
  await fs.mkdir(path.join(directory, '.hidden'), { recursive: true })
  await fs.mkdir(path.join(directory, 'node_modules', 'pkg'), { recursive: true })
  await fs.writeFile(path.join(directory, 'src', 'main.ts'), '')
  await fs.writeFile(path.join(directory, 'src', 'nested', 'deep.ts'), '')
  await fs.writeFile(path.join(directory, '.hidden', 'private.ts'), '')
  await fs.writeFile(path.join(directory, 'node_modules', 'pkg', 'index.ts'), '')
  const tool = new FindTool({ workspaceRoot })

  const visible = await tool.execute({ pattern: '**/*.ts', path: 'find-case', type: 'file' })
  const shallow = await tool.execute({
    pattern: '*.ts',
    path: 'find-case',
    type: 'file',
    max_depth: 2,
    max_results: 1
  })

  assert.equal(visible.success, true)
  assert.match(visible.content, /find-case\/src\/main\.ts/)
  assert.match(visible.content, /find-case\/src\/nested\/deep\.ts/)
  assert.doesNotMatch(visible.content, /private\.ts|node_modules/)
  assert.equal(shallow.metadata?.result_count, 1)
  assert.equal(shallow.metadata?.truncated, true)
})

test('ls lists metadata, hides protected entries and does not follow symlinks', async () => {
  const directory = path.join(workspaceRoot, 'ls-case')
  await fs.mkdir(path.join(directory, 'folder'), { recursive: true })
  await fs.mkdir(path.join(directory, '.git'), { recursive: true })
  await fs.writeFile(path.join(directory, 'file.txt'), 'hello')
  await fs.writeFile(path.join(directory, '.hidden.txt'), 'hidden')
  await fs.symlink(path.join(sandboxRoot, 'outside'), path.join(directory, 'outside-link'))
  const tool = new LsTool({ workspaceRoot })

  const normal = await tool.execute({ path: 'ls-case' })
  const hidden = await tool.execute({ path: 'ls-case', include_hidden: true })
  const bounded = await tool.execute({ path: 'ls-case', max_entries: 1 })

  assert.equal(normal.success, true)
  assert.match(normal.content, /^d\t-\t[^\n]+\tls-case\/folder\//m)
  assert.match(normal.content, /^f\t5\t[^\n]+\tls-case\/file\.txt$/m)
  assert.match(normal.content, /^l\t[^\t]+\t[^\n]+\tls-case\/outside-link$/m)
  assert.doesNotMatch(normal.content, /\.hidden\.txt|\.git/)
  assert.match(hidden.content, /\.hidden\.txt/)
  assert.doesNotMatch(hidden.content, /\.git/)
  assert.equal(normal.metadata?.protected_entries_skipped, 1)
  assert.equal(bounded.metadata?.truncated, true)
})

test('search tools reject workspace escapes and support cancellation', async () => {
  const outsideDirectory = path.join(sandboxRoot, 'search-outside')
  const insideDirectory = path.join(workspaceRoot, 'search-inside')
  await fs.mkdir(outsideDirectory)
  await fs.mkdir(insideDirectory)
  await fs.mkdir(path.join(insideDirectory, 'child'))
  await fs.symlink(outsideDirectory, path.join(workspaceRoot, 'search-root-link'))
  await fs.symlink(insideDirectory, path.join(workspaceRoot, 'search-inside-link'))
  const grep = new GrepTool({ workspaceRoot })
  const find = new FindTool({ workspaceRoot })
  const ls = new LsTool({ workspaceRoot })

  const [grepEscape, findEscape, lsEscape] = await Promise.all([
    grep.execute({ pattern: 'x', path: '../search-outside' }),
    find.execute({ pattern: '*', path: 'search-root-link' }),
    ls.execute({ path: '../search-outside' })
  ])
  const intermediateSymlink = await ls.execute({ path: 'search-inside-link/child' })
  const abortController = new AbortController()
  abortController.abort()
  const cancelled = await find.execute({ pattern: '*' }, { signal: abortController.signal })

  assert.equal(grepEscape.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(findEscape.error?.code, 'SYMLINK_NOT_ALLOWED')
  assert.equal(lsEscape.error?.code, 'OUTSIDE_WORKSPACE')
  assert.equal(intermediateSymlink.error?.code, 'SYMLINK_NOT_ALLOWED')
  assert.equal(cancelled.error?.code, 'SEARCH_CANCELLED')
})

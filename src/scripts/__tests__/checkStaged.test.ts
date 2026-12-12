import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const cli = fileURLToPath(new URL('../../../scripts/check-staged.mjs', import.meta.url))
const compiler = createRequire(import.meta.url).resolve('vue-tsc/bin/vue-tsc.js')

it('逐次检查链接工作树的暂存版本，并保留索引、部分暂存和未跟踪文件', () => {
  const temp = mkdtempSync(join(tmpdir(), 'zzz staged test '))
  const repo = join(temp, 'repo')
  const work = join(temp, 'linked tree')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd()
  try {
    mkdirSync(repo)
    git(repo, 'init', '-q')
    const pkg = {
      name: 'staged-check-fixture', version: '1.0.0', private: true,
      scripts: { 'typecheck:inc': 'node types.cjs -b', 'validate:specs': 'node validate.cjs' },
    }
    const files: Record<string, string> = {
      'package.json': JSON.stringify(pkg),
      'package-lock.json': JSON.stringify({
        name: pkg.name, version: pkg.version, lockfileVersion: 3,
        packages: { '': { name: pkg.name, version: pkg.version } },
      }),
      'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['*.ts'] }),
      'types.cjs': `require(${JSON.stringify(compiler)})`,
      'validate.cjs': "if (require('node:fs').readFileSync('spec', 'utf8') !== 'ok') throw Error('invalid staged spec')",
      'state.d.ts': 'export interface State { old: number }',
      'consumer.ts': "import type { State } from './state'; export const read = (s: State) => s.old",
      spec: 'ok',
    }
    for (const [name, content] of Object.entries(files)) writeFileSync(join(repo, name), content)
    git(repo, 'add', '--', ...Object.keys(files))
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline')
    git(repo, 'worktree', 'add', '-q', '--detach', work, 'HEAD')
    const index = git(work, 'rev-parse', '--path-format=absolute', '--git-path', 'index')
    function check() {
      const before = readFileSync(index)
      const result = spawnSync(process.execPath, [cli], { cwd: work, encoding: 'utf8' })
      expect(readFileSync(index)).toEqual(before)
      return { status: result.status, output: result.stdout + result.stderr }
    }

    const consumer = files['consumer.ts'].replace('s.old', 's.slot')
    writeFileSync(join(work, 'consumer.ts'), consumer)
    git(work, 'add', '--', 'consumer.ts')
    writeFileSync(join(work, 'consumer.ts'), consumer.replace('s.slot', 's.wip'))
    writeFileSync(join(work, 'untracked.ts'), 'const broken: number = false')
    writeFileSync(join(work, 'state.d.ts'), 'export interface State { slot: number }')
    const missingDeclaration = check()
    expect(missingDeclaration.status).toBe(1)
    expect(missingDeclaration.output).toMatch(/TS2339.*slot/)

    git(work, 'add', '--', 'state.d.ts')
    writeFileSync(join(work, 'spec'), 'bad')
    git(work, 'add', '--', 'spec')
    writeFileSync(join(work, 'spec'), 'ok')
    const badSpec = check()
    expect(badSpec.status).toBe(1)
    expect(badSpec.output).toContain('invalid staged spec')

    git(work, 'add', '--', 'spec')
    const complete = check()
    expect(complete.status, complete.output).toBe(0)
    expect(git(work, 'show', ':consumer.ts')).toBe(consumer)
    expect(readFileSync(join(work, 'consumer.ts'), 'utf8')).toBe(consumer.replace('s.slot', 's.wip'))
    expect(readFileSync(join(work, 'untracked.ts'), 'utf8')).toBe('const broken: number = false')
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}, 120_000)

#!/usr/bin/env node
/**
 * npm run check:staged：检查 git commit 将会提交的完整暂存树，支持部分暂存和链接工作树。
 * 从暂存的 lockfile 在临时目录安装依赖；两个检查的生成物也留在该目录。
 */
import { execFileSync, execSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function git(args, options = {}) {
  return execFileSync('git', args, { encoding: 'utf8', ...options }).trimEnd()
}

function checkStaged() {
  const gitDir = git(['rev-parse', '--absolute-git-dir'])
  const liveIndex = git(['rev-parse', '--path-format=absolute', '--git-path', 'index'])
  const temp = mkdtempSync(join(tmpdir(), 'zzz-check-staged-'))
  try {
    const snapshot = join(temp, 'tree')
    mkdirSync(snapshot)
    const gitEnv = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: snapshot }
    function stagedTree() {
      const copy = join(temp, 'index-copy')
      copyFileSync(liveIndex, copy)
      // write-tree 会刷新缓存树，只让它读写副本；冲突在这里直接失败。
      return git(['write-tree'], { env: { ...gitEnv, GIT_INDEX_FILE: copy } })
    }

    const tree = stagedTree()
    const options = { cwd: snapshot, env: { ...gitEnv, GIT_INDEX_FILE: join(temp, 'checkout-index') } }
    git(['read-tree', tree], options)
    git(['checkout-index', '--all', '--ignore-skip-worktree-bits'], options)
    console.log('[check:staged] Git tree ' + tree)
    const env = { ...process.env }
    for (const name of git(['rev-parse', '--local-env-vars']).split(/\r?\n/)) delete env[name]
    // 使用该树自己的依赖和脚本。命令固定，路径只通过 cwd 传入。
    for (const command of ['npm ci --prefer-offline --no-audit --no-fund', 'npm run typecheck:inc', 'npm run validate:specs']) {
      console.log('[check:staged] ' + command)
      execSync(command, { cwd: snapshot, env, stdio: 'inherit' })
    }
    if (stagedTree() !== tree) throw new Error('检查期间暂存内容已变化，请重新运行。')
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

try {
  checkStaged()
} catch (error) {
  console.error('[check:staged]', error.message)
  process.exitCode = 1
}

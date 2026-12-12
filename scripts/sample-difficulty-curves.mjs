#!/usr/bin/env node
/**
 * node scripts/sample-difficulty-curves.mjs [--jobs=4] [preset-id ...]
 * stdout 每行一个 JSON（各队原始落点，最后一行为汇总）；Vitest 日志走 stderr。
 * 唯一显式绑定失衡轴且另设 altAxes 的长例可单测：node scripts/sample-difficulty-curves.mjs banyue-liuyin-lucia
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { workerCap } from './lib/worker-cap.mjs'

// 固定 ID 便于跨版本复测。覆盖 17 个职业 × 属性组合，含下列已知敏感场景。
const sample = [
  'auto-1521-1251-1311', 'auto-1401-1411-1031', // 历史 G4 反例
  'auto-1461-1031-1521', // T182：仅从①出发可能错过③的更佳局部解
  'banyue-norma-lucia', // ② 可缺失，④的 progress 臂能赢过 baseline 臂
  'auto-1591-1571-1211', // 本期 G4 round 对照中降幅最大的预设
  'sunbringer-v3-roxy-robin', // beta 快照
  'auto-1611-1141-1211', 'yidhari-jufufu-lucia', 'billy-trigger-lucia', 'yixuan-roxy-lucia',
  'auto-1591-1141-1211', 'auto-1041-1571-1311', 'auto-1431-1341-1481', 'auto-1091-1561-1581',
  'auto-1181-1511-1411', 'auto-1511-1561-1581', 'auto-1171-1561-1581', 'auto-1581-1511-1411',
  'auto-1501-1141-1491', 'claret-koleda-rina',
]
const root = fileURLToPath(new URL('../', import.meta.url))
const testFile = 'src/composables/__tests__/difficultyCurveFullLibrary.test.ts'

async function runShard(dir, ids) {
  const child = spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', testFile, '--maxWorkers=1'], {
    cwd: root,
    env: { ...process.env, PROBE_DIFF_FULL: '0', PROBE_DIFF_SAMPLE_DIR: dir, PROBE_DIFF_SAMPLE_IDS: ids.join(',') },
    stdio: ['ignore', process.stderr, process.stderr],
  })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve(code === 0))
  })
}

const { positionals, values } = parseArgs({ allowPositionals: true, options: { jobs: { type: 'string' } } })
const ids = positionals.length ? positionals : sample
if (new Set(ids).size !== ids.length || ids.some(id => !/^[a-z\d][a-z\d_-]*$/i.test(id))) {
  throw new Error('预设 ID 必须有效且不能重复')
}
const cap = workerCap(availableParallelism(), totalmem() / 1024 / 1024)
const requested = Number(values.jobs ?? Math.min(6, cap))
if (!Number.isInteger(requested) || requested < 1) throw new Error('--jobs 必须是正整数')
const jobs = Math.min(requested, cap, ids.length)
const dir = await mkdtemp(join(tmpdir(), 'difficulty-curve-sample-'))
const started = performance.now()
try {
  const shards = Array.from({ length: jobs }, (_, i) => ids.filter((_, j) => j % jobs === i))
  const results = await Promise.allSettled(shards.map(shard => runShard(dir, shard)))
  const missingRows = [], missingEndpoints = [], nonFinite = [], negativeGain = [], negativeMaxProgress = []
  const downhillSegments = []
  let valid = 0, improved = 0
  for (const id of ids) {
    let row
    try { row = JSON.parse(await readFile(join(dir, id + '.json'), 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      missingRows.push(id)
      continue
    }
    console.log(JSON.stringify(row))
    const { base, final, gain, points } = row
    // 沿实际落点顺序比较；横轴 x 也可能回退，保留其符号以区别两种下降。
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1], to = points[i]
      if (Number.isFinite(from.dmg) && Number.isFinite(to.dmg) && to.dmg < from.dmg) {
        downhillSegments.push({ id, from: from.point, to: to.point, deltaDamage: to.dmg - from.dmg, deltaX: to.x - from.x })
      }
    }
    const finite = [base, final, gain, ...points.map(p => p.dmg)].every(Number.isFinite)
    const endpoints = points[0]?.point === 'baseline' && points.at(-1)?.point === 'max'
    if (!finite) nonFinite.push(id)
    if (!endpoints) missingEndpoints.push(id)
    if (!endpoints || !finite) continue
    valid++
    const maxDamage = points.at(-1).dmg
    const delta = maxDamage - points[0].dmg
    if (delta > 1e-6) improved++
    if (delta < 0) negativeGain.push({ id, gain: delta })
    const progress = points.find(p => p.point === 'progress')
    if (progress && maxDamage < progress.dmg) negativeMaxProgress.push({ id, delta: maxDamage - progress.dmg })
  }
  const passed = results.every(r => r.status === 'fulfilled' && r.value)
    && valid === ids.length && (positionals.length > 0 || improved > ids.length * 0.3)
  console.log(JSON.stringify({
    passed, requested: ids.length, valid, improved, missingRows, missingEndpoints, nonFinite,
    negativeGain, negativeMaxProgress, downhillSegments, jobs, seconds: (performance.now() - started) / 1000,
  }))
  if (!passed) process.exitCode = 1
} finally {
  await rm(dir, { recursive: true, force: true })
}

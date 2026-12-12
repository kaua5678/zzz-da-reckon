/**
 * T140c 卡 §6.5 的**全库判据**：④ 点伤害 ≥ ① 点伤害（97 队逐队）。
 *
 * > 「④ 点伤害 ≥ ① 点伤害（**全库 97 队逐队断言**）——这是『难度上升 ⇒ 总伤上升』的机器判据。」
 *
 * ## 为什么单独一个文件（而不是塞进 `difficultyCurve.test.ts`）
 *
 * 全库逐队曲线（含一次 `joint-levers` 联合搜索 + ②③ 网格）在 2026-12-04 @`4ae456a1`
 * 扫描 111 队已耗时 **15231.609s**；旧「97 队 / 5~7 分钟」口径作废。
 * `difficultyCurve.test.ts` 是**单队/纯函数**判据，
 * 把它拖成全库会让「改一行跑一次」的反馈环失效。
 *
 * ⇒ 本文件**默认不跑**（`describe.runIf`），由验收/回归时显式开启：
 * ```bash
 * PROBE_DIFF_FULL=1 npx vitest run src/composables/__tests__/difficultyCurveFullLibrary.test.ts
 * ```
 * ⚠ 卡 §6 的验收条目就是「全库逐队断言」⇒ **合并前必须跑一次这个开关**，不能只看单队用例。
 *
 * ## 这条判据为什么值得单独存在（它抓过一次真缺陷）
 *
 * 卡 §3.1 字面把 ④ 定义为「现状 G2+G4+G5 全开」，实测**2 队违例**
 * （`auto-1521-1251-1311` −2.158M、`auto-1401-1411-1031` −3.528M）。
 * 逐杠杆消融定位元凶 = **G4（计数投影）**：它单独作用于 ① 时 **21/97 队为负**（最坏 −12.476M）
 * ⇒ 它不是单调增益的难度旋钮，而是计数口径。去掉 G4 后本判据 0 队违例。
 * 证据：`.zc/perf/T140cPredict{3,4,5}.perf.ts`；否决记录见 `docs/ENGINE_PIPELINE_GUIDE.md` §4。
 *
 * ## 判据的三态（不只看「没红」）
 *
 * ① **覆盖面**：扫到的队数必须 == `teamPresets.length`（防扫描面塌陷成"全绿"）；
 * ② **非平凡性**：必须有相当比例的队 ④ > ①（若全体 Δ=0，说明旋钮整体失效而判据假绿）；
 * ③ **逐队 ④ ≥ ①**（负控：任何一队为负即红，并打印队名与数值）。
 */
import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mockStaticFetch, newPinia, setupHarness } from '@/test/harness'
import { withAnalysisScenario } from '@/composables/analysisScenario'
import { computeDifficultyCurves } from '@/composables/difficultyCurve'
import { teamPresets } from '@/data/teamPresets'
import type { BossPreset, BossPresetPhase } from '@/types/bossPreset'

/** 默认不跑（全库重扫描）；验收时 `PROBE_DIFF_FULL=1` 开启 */
const ENABLED = process.env.PROBE_DIFF_FULL === '1'

// scripts/sample-difficulty-curves.mjs 显式指定少量队伍；全库入口始终扫描 teamPresets。
const sampleDir = ENABLED ? undefined : process.env.PROBE_DIFF_SAMPLE_DIR

describe.runIf(ENABLED || sampleDir)('T140c §6.5 逐队判据：④ ≥ ①（难度上升 ⇒ 总伤上升）', () => {
  it('④ ≥ ①，且覆盖面/非平凡性自证', async () => {
    newPinia()
    mockStaticFetch()
    const { catalog } = await setupHarness(['', '', ''], { productionBasicWeights: true })
    await catalog.loadBuildRecommendations()
    // Boss = 最新期里第一个（与页面 `TeamComparePage` onMounted 同口径；卡的数字就在这个面上量的）
    const data = await catalog.loadBossPresets()
    const sorted = [...(data.bosses ?? [])].sort((a, b) =>
      String(b.phases[0]?.begin ?? '').localeCompare(String(a.phases[0]?.begin ?? '')))
    const boss = sorted[0]! as BossPreset
    const phase = boss.phases[0]! as BossPresetPhase
    const presets = sampleDir ? (process.env.PROBE_DIFF_SAMPLE_IDS ?? '').split(',').map(id => {
      const preset = teamPresets.find(p => p.id === id)
      if (!preset) throw new Error(`未知预设 ${id}`)
      return preset
    }) : teamPresets

    const violations: string[] = []
    /**
     * **④ ≥ ③**（T182）：④「最高」是两条入口取高（① / ③），而 ③ 只存在时才有这条判据。
     * 旧单臂口径实测会让 ④ 低于 ③（`auto-1461-1031-1521`：③ 68.53M > ④ 66.39M）⇒ 全库也要有看守。
     */
    const violations43: string[] = []
    const errors: string[] = []
    let scanned = 0
    let improved = 0
    let axisMissing = 0
    let totalPoints = 0
    /** ④ 胜出入口分布（诊断：臂 B 实际赢了多少队 —— 全 0 说明臂 B 是空转） */
    const byEntry: Record<string, number> = { baseline: 0, progress: 0 }

    for (const preset of presets) {
      try {
        const start = performance.now()
        const [row] = await withAnalysisScenario(s =>
          computeDifficultyCurves(s, { presets: [preset], boss, phase }))
        const L = row!.ladder
        if (sampleDir) {
          const row = {
            id: preset.id, group: preset.group, subgroup: preset.subgroup,
            boss: boss.name, phase: phase.begin, librarySize: teamPresets.length,
            seconds: (performance.now() - start) / 1000,
            base: L.base, final: L.final, gain: L.gain,
            points: L.points.map(p => ({ point: p.point, dmg: p.dmg, x: p.x, knobs: p.knobs, axis: p.axis.kind })),
            truncated: L.axisTruncated.map(p => ({ point: p.point, dmg: p.dmg, reason: p.reason })),
            axisMissing: L.axisPointMissing, maxEntry: L.maxEntry, maxArms: L.maxArms,
            progressMergedIntoMax: !!L.progressMergedIntoMax,
          }
          writeFileSync(join(sampleDir, `${preset.id}.json`), JSON.stringify(row))
        }
        scanned++
        totalPoints += L.points.length
        if (L.axisPointMissing) axisMissing++
        if (L.maxEntry) byEntry[L.maxEntry] = (byEntry[L.maxEntry] ?? 0) + 1
        // ①④ 恒存在（卡 §4）
        expect(L.points[0]!.point, `${preset.id}: 首点必须是 baseline`).toBe('baseline')
        expect(L.points[L.points.length - 1]!.point, `${preset.id}: 末点必须是 max`).toBe('max')
        // 点数 1~4（卡 §6.2）
        expect(L.points.length, `${preset.id}: 点数必须 1~4`).toBeLessThanOrEqual(4)
        expect([L.base, L.final, L.gain, ...L.points.map(p => p.dmg)].every(Number.isFinite),
          `${preset.id}: 各点伤害和端点差必须为有限数`).toBe(true)
        const baseline = L.points[0]!.dmg
        const maxDamage = L.points[L.points.length - 1]!.dmg
        const gain = maxDamage - baseline
        expect([L.base, L.final, L.gain], `${preset.id}: 汇总与实际落点必须一致`)
          .toEqual([baseline, maxDamage, gain])
        if (gain > 1e-6) improved++
        if (gain < -1e-6) {
          violations.push(`${preset.id}: ①=${(L.base / 1e6).toFixed(3)}M ④=${(L.final / 1e6).toFixed(3)}M Δ=${(L.gain / 1e6).toFixed(3)}M`)
        }
        // ★ T182：④ ≥ ③（有 ③ 的队才判）
        const prog = L.points.find(p => p.point === 'progress')
        const maxPt = L.points.find(p => p.point === 'max')!
        if (prog && maxPt.dmg < prog.dmg - 1e-6) {
          violations43.push(`${preset.id}: ③=${(prog.dmg / 1e6).toFixed(3)}M ④=${(maxPt.dmg / 1e6).toFixed(3)}M Δ=${((maxPt.dmg - prog.dmg) / 1e6).toFixed(3)}M`)
        }
      } catch (e) {
        errors.push(`${preset.id}: ${(e as Error).message.slice(0, 120)}`)
      }
    }

    // ② 覆盖面自证（防扫描面塌陷成"全绿"）
    expect(scanned, `必须扫完所选的 ${presets.length} 队`).toBe(presets.length)
    expect(errors, `逐队求值不得抛错：\n${errors.join('\n')}`).toEqual([])
    // ③ 非平凡性：若 ④ 相对 ① 全体零增益，说明旋钮整体失效而判据假绿
    // 抽样器会在所有分片收齐后对整组应用同一比例。
    if (!sampleDir) {
      expect(improved, '必须有相当比例的队 ④ > ①（否则判据对"旋钮失效"零判别力）')
        .toBeGreaterThan(teamPresets.length * 0.3)
    }
    // ④ 核心判据：逐队 ④ ≥ ①
    expect(violations, `④ < ① 的队（难度上升却没涨伤害）：\n${violations.join('\n')}`).toEqual([])
    // ⑤ T182 核心判据：有 ③ 的队逐队 ④ ≥ ③（最高点必须是天花板）
    expect(violations43, `④ < ③ 的队（最高难度反而低伤）：\n${violations43.join('\n')}`).toEqual([])

    // 诊断输出（跑一次就能看到全库形态；失败时也打印）
    console.log(`${sampleDir ? 'T140C_SAMPLE' : 'T140C_FULL'} scanned=${scanned} improved=${improved} axisPointMissing=${axisMissing} `
      + `avgPoints=${(totalPoints / Math.max(1, scanned)).toFixed(2)} `
      + `maxEntries=${JSON.stringify(byEntry)} `
      + `violations43=${violations43.length}`)
    // per-test：2026-12-04 的 3600s 时限在 15231.609s 同步扫描结束后才报 timeout；留 6h 真实求值窗口。
  }, 21_600_000)
})

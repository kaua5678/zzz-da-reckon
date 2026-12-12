import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as replayAdapter from '@/composables/runReplayAdapter'
import { adaptRunReplay, assertRunReplayCalculatorReady } from '@/composables/runReplayAdapter'
import type { RunReplayAdapterResult } from '@/composables/runReplayAdapter'
import { setupHarness } from '@/test/harness'
import { inspectReplayPack } from '../../../scripts/lib/replay-pack-readiness.mjs'
import type { ReplayAdapterApi, ReplayAdapterResult } from '../../../scripts/lib/replay-pack-readiness.mjs'
import { analyzeFourAgentFidelity } from '../../../scripts/replay-four-agent-fidelity.mjs'
import {
  evaluateFourAgentHitEligibility,
  predictFourAgentHits,
  summarizeFourAgentHitPredictions,
} from '../../../scripts/lib/four-agent-hit-prediction.mjs'
import type { FourAgentEligibilityInput } from '../../../scripts/lib/four-agent-hit-prediction.mjs'

const summarizeReplayActionAssociations = (replayAdapter as unknown as {
  summarizeReplayActionAssociations?: ReplayAdapterApi['summarizeReplayActionAssociations']
}).summarizeReplayActionAssociations
const adapterDescribe = describe.skipIf(summarizeReplayActionAssociations === undefined)

function hasObservedOwnerEvidence(value: unknown): value is {
  observedOwnerRows: ReplayAdapterResult['observedOwnerRows']
  observedOwnerSummary: ReplayAdapterResult['observedOwnerSummary']
} {
  if (typeof value !== 'object' || value === null) return false
  const row = value as { observedOwnerRows?: unknown; observedOwnerSummary?: unknown }
  return Array.isArray(row.observedOwnerRows) && typeof row.observedOwnerSummary === 'object' && row.observedOwnerSummary !== null
}

function hasFullAdapterResult(value: ReplayAdapterResult): value is ReplayAdapterResult & RunReplayAdapterResult {
  const row = value as unknown as Record<string, unknown>
  return [
    'enemy', 'globalBuffs', 'team', 'discEffectCoverages', 'defReductionPerRow',
    'interactionInputs', 'interactionOverrides', 'comboAlignOverrides', 'actionAssociations',
  ].every(key => key in row)
}

const adapterApi: ReplayAdapterApi = {
  bindRunReplayEnemyPreset: replayAdapter.bindRunReplayEnemyPreset,
  // 外国adapter能力未落地时整组skip；存在时用unknown收窄，不补any或伪造声明。
  adaptRunReplay: (...args) => {
    const result = adaptRunReplay(...args)
    if (!hasObservedOwnerEvidence(result)) throw new Error('runReplayAdapter observed owner capability unavailable')
    return {
      ...result,
      observedOwnerRows: result.observedOwnerRows.map(row => ({ ...row })),
      observedOwnerSummary: { ...result.observedOwnerSummary },
    }
  },
  assertRunReplayCalculatorReady: result => {
    if (!hasFullAdapterResult(result)) throw new Error('runReplayAdapter full result capability unavailable')
    assertRunReplayCalculatorReady(result)
  },
  summarizeReplayActionAssociations: replay => {
    if (!summarizeReplayActionAssociations) throw new Error('runReplayAdapter association capability unavailable')
    return summarizeReplayActionAssociations(replay)
  },
}
const b39Pack = join(process.cwd(), '.zc/reconcile/build-recovery/exports/secilia-1671/pack')
const b39RawPath = '/mnt/f/3.2/Combat Logs/2026-12-03/Battle 39/combat-log.json'
const b39ConfigPath = join(b39Pack, 'calculator-config.json')
const b39ReplayPath = join(b39Pack, 'calculator-replay.json')
const b39ManifestPath = join(process.cwd(), '.zc/reconcile/build-recovery/manifest.json')
const b39It = [b39RawPath, b39ConfigPath, b39ReplayPath, b39ManifestPath].every(existsSync) ? it : it.skip
const temporary: string[] = []
afterEach(() => {
  while (temporary.length) rmSync(temporary.pop()!, { recursive: true, force: true })
})

function observed(value: unknown) {
  return { value, source: 'observed' }
}

function columnar(rows: Array<Record<string, unknown>>) {
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))]
  return { columns, rows: rows.map(row => columns.map(column => row[column])) }
}

async function engineFixture() {
  const harness = await setupHarness([{ agentId: '1251', cinemaLevel: 0 }], { fixtures: 'product' })
  const root = mkdtempSync(join(tmpdir(), 'four-agent-hit-prediction-'))
  temporary.push(root)
  const pack = join(root, 'pack')
  mkdirSync(pack, { recursive: true })
  const configPath = join(pack, 'calculator-config.json')
  const replayPath = join(pack, 'calculator-replay.json')
  const rawPath = join(root, 'combat-log.json')
  const battle = '2026-12-04 Synthetic 1'
  const character = JSON.parse(JSON.stringify(harness.config.team[0]))
  const enemy = JSON.parse(JSON.stringify(harness.config.enemy)) as Record<string, unknown>
  const EnemyConfig: Record<string, unknown> = { kind: observed('synthetic-direct-target') }
  for (const [key, value] of Object.entries(enemy)) {
    if (key === 'defReduction') {
      EnemyConfig[key] = null
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      EnemyConfig[key] = Object.fromEntries(Object.entries(value).map(([child, cell]) => [child, observed(cell)]))
    } else {
      EnemyConfig[key] = observed(value)
    }
  }
  const config = {
    format: 'calculator-config/1',
    replayFormat: 'calculator-replay/1',
    EnemyConfig,
    GlobalBuffRow: [],
    CharacterConfig: [character],
    nullPolicy: { rejectOnModeled: [] },
  }
  const hit = {
    time_s: 1,
    damage_owner_id: '1251',
    skill_id: 1251001,
    element: 'Electric',
    damage_unrounded: 100.6,
    damage_final: 101,
    damage: 101,
    hit_split: 0.5,
    crit: 'No',
    during_stun: 'No',
    effective_def: Number(enemy.defense),
    def_multiplier: 0.5,
    dmg_bonus_multiplier: 1,
    dmg_taken_multiplier: 1,
    res_multiplier: 1,
    final_multiplier: 1,
    anomaly_proficiency_multiplier: null,
    anomaly_dmg_multiplier: null,
    level_multiplier: null,
  }
  const raw = {
    battle,
    build: [{
      agent_id: '1251', member: 'Qingyi', cinema_level: 0,
      skills: 'basic=12,dodge=12,assist=12,special=12,chain=12,ultimate=12,core=7',
    }],
    hits: [hit],
  }
  const replay = {
    format: 'calculator-replay/1',
    meta: {
      battle,
      sourceFiles: [{ path: rawPath, sha256: createHash('sha256').update(JSON.stringify(raw)).digest('hex') }],
      provenance: { modeled: [], derived: [] },
    },
    enemy: { kind: observed('synthetic-direct-target') },
    summary: { totalDamage: 101, byOwner: { '1251': { hits: 1, damage: 101 } } },
    axis: { actionInstances: [] },
    openGaps: [],
  }
  writeFileSync(rawPath, JSON.stringify(raw))
  writeFileSync(configPath, JSON.stringify(config))
  writeFileSync(replayPath, JSON.stringify(replay))
  const readiness = inspectReplayPack(configPath, { baseDir: root, adapterApi })
  const recovery = {
    status: 'restored',
    observed: true,
    expectedRosterAgentIds: ['1251'],
    buildAlignment: { status: 'bracketed-identical', consistentWithBattle: true },
    team: [{ agentId: '1251', complete: true, rawObserved: { present: true } }],
    singleHitIdentityGate: {
      status: 'passed', noAttackerNameFallback: true, damageOwnerIdAllNull: false, targetOwnerIdRows: 1,
    },
    hits: { singleHitUsable: true },
  }
  const input: FourAgentEligibilityInput = {
    targetAgentId: '1251', battle, logSha256: replay.meta.sourceFiles[0].sha256,
    raw, config, replay, recovery, readiness,
    source: { mode: 'pack', battle, dir: root, packDir: pack, rawPath, configPath, replayPath, raw, config, replay },
  }
  return { input, configPath, replayPath, readiness }
}

adapterDescribe('fourAgentHitPrediction 同夹具资格门', () => {
  it('bracketed 不覆盖 owner/全队/modeled/openGaps；不合格绝不调用 engine', async () => {
    const fixture = await engineFixture()
    const input = structuredClone(fixture.input) as FourAgentEligibilityInput
    input.config.nullPolicy.rejectOnModeled = ['bodySize']
    input.config.EnemyConfig.bodySize = { value: 'large', source: 'modeled', affectedRows: 1 }
    input.replay.meta.provenance.modeled = ['enemy.bodySize']
    input.replay.openGaps = [
      { kind: 'modeled', field: 'enemy.bodySize', message: 'modeled value at enemy.bodySize', affectedRows: 1 },
      { kind: 'capture-missing', message: 'owner / parent hitSplit unavailable', affectedRows: null },
    ]
    input.recovery.expectedRosterAgentIds = ['1251', '1631']
    input.recovery.singleHitIdentityGate.status = 'blocked'
    input.recovery.hits.singleHitUsable = false
    writeFileSync(fixture.configPath, JSON.stringify(input.config))
    writeFileSync(fixture.replayPath, JSON.stringify(input.replay))
    input.readiness = inspectReplayPack(fixture.configPath, { baseDir: tmpdir(), adapterApi })
    const eligibility = evaluateFourAgentHitEligibility(input)
    expect(eligibility.eligible).toBe(false)
    expect(eligibility.predictedDamage).toBeNull()
    expect(eligibility.failedGates.map(row => row.id)).toEqual(expect.arrayContaining([
      'build.fullTeamIdentity', 'singleHitIdentity.owner', 'strictAdapter',
      'enemy.modeled:enemy.bodySize', 'openGaps[0]:modeled', 'openGaps[1]:capture-missing',
    ]))
    expect(eligibility.evidence.approximate.length).toBeGreaterThan(0)
    expect(eligibility.evidence.unresolved.length).toBeGreaterThan(0)
    const bridge = vi.fn()
    const result = predictFourAgentHits(input, { runEngineBridge: bridge, fusionIds: new Set() })
    expect(result.eligible).toBe(false)
    expect(result.predictedDamage).toBeNull()
    expect(result.hits).toEqual([])
    expect(bridge).not.toHaveBeenCalled()
  })

  it('真实 strict adapter 通过后才进最小单发桥；final/unrounded 与 move 残差分列', async () => {
    const fixture = await engineFixture()
    expect(fixture.readiness.strictStage).toBe('complete')
    expect(fixture.readiness.strictError).toBeNull()
    const eligibility = evaluateFourAgentHitEligibility(fixture.input)
    expect(eligibility.failedGates).toEqual([])
    expect(eligibility.eligible).toBe(true)
    const bridge = vi.fn((_source: unknown, groups: any[]) => ({
      enginePath: 'deterministic existing-bridge fixture',
      results: groups.map(group => ({ key: group.key, status: 'ok', enginePerRowCall: 200 })),
    }))
    const result = predictFourAgentHits(fixture.input, { runEngineBridge: bridge, fusionIds: new Set() })
    expect(bridge).toHaveBeenCalledOnce()
    expect(bridge.mock.calls[0][1][0].identityBasis).toBe('observed:damage_owner_id')
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]).toMatchObject({
      observed: { final: 101, finalBasis: 'damage_final', unrounded: 100.6 },
      predicted: { final: 100, unrounded: null },
      predictedDamage: 100,
      residual: { final: 1, unrounded: null },
    })
    expect(result.hits[0].rounding.observedDelta).toBeCloseTo(0.4)
    expect(result.moves[0].residualFinal).toEqual({ count: 1, medianAbsolute: 1, maxAbsolute: 1 })
    expect(result.moves[0].residualUnrounded).toEqual({ count: null, medianAbsolute: null, maxAbsolute: null })
    expect(result.rounding).toMatchObject({ count: 1, integerMatchCount: 1, integerMismatchCount: 0 })
    const second = structuredClone(result.hits[0])
    second.residual.final = -3
    second.observed.final = 2
    second.observed.unrounded = 2.2
    second.rounding.observedDelta = -0.2
    const summary = summarizeFourAgentHitPredictions([result.hits[0], second])
    expect(summary.moves[0].residualFinal).toEqual({ count: 2, medianAbsolute: 2, maxAbsolute: 3 })
    expect(summary.overall.observedRounding).toMatchObject({ count: 2, integerMatchCount: 2, integerMismatchCount: 0 })
  })

  it('最小合成 pack 实跑既有 Vitest engine bridge并接入CLI门；open 状态仍不伪造 predictedDamage', async () => {
    const fixture = await engineFixture()
    const result = predictFourAgentHits(fixture.input, { fusionIds: new Set() })
    expect(result.eligible).toBe(true)
    expect(result.engine?.path).toContain('useResourceCalc')
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0].observed).toEqual({ final: 101, finalBasis: 'damage_final', unrounded: 100.6 })
    // 四人CLI消费combat-log列式表；仅转换编码，不改变fixture任何观测值。
    const fidelityRaw = { ...fixture.input.raw, build: columnar(fixture.input.raw.build), hits: columnar(fixture.input.raw.hits) }
    const fidelity = analyzeFourAgentFidelity(fidelityRaw, { hitPredictions: { '1251': result } })
    expect(fidelity.agents['1251'].hitPredictionGate).toMatchObject({ observedHitCount: 1, observedFinalHitCount: 1 })
    if (result.hits[0].predicted.final === null) {
      expect(result.hits[0].status).toBe('systematic-open')
      expect(result.hits[0].gap).toBeTruthy()
      expect(result.hits[0].residual).toEqual({ final: null, unrounded: null })
      expect(fidelity.agents['1251'].hitPredictionGate).toMatchObject({ accepted: false, predictedHitCount: 0, predictedDamage: null })
      expect(fidelity.damageAcceptance.allowed).toBe(false)
    } else {
      expect(result.hits[0].residual.final).toBeCloseTo(101 - result.hits[0].predicted.final!)
      expect(result.moves[0].residualFinal.count).toBe(1)
      expect(fidelity.agents['1251'].hitPredictionGate).toMatchObject({ accepted: true, predictedHitCount: 1, predictedDamage: result.hits[0].predicted.final })
      expect(fidelity.damageAcceptance.allowed).toBe(true)
    }
    expect(result.hits[0].predicted.unrounded).toBeNull()
    expect(result.hits[0].residual.unrounded).toBeNull()
  }, 120000)

  b39It('B39完整bracketed阵容仍被真实owner/adapter/environment停止门拒绝', () => {
    const rawBytes = readFileSync(b39RawPath)
    const raw = JSON.parse(rawBytes.toString('utf8'))
    const config = JSON.parse(readFileSync(b39ConfigPath, 'utf8'))
    const replay = JSON.parse(readFileSync(b39ReplayPath, 'utf8'))
    const manifest = JSON.parse(readFileSync(b39ManifestPath, 'utf8'))
    const recovery = manifest.items.find((row: { slug?: string }) => row.slug === 'secilia-1671')
    const readiness = inspectReplayPack(b39ConfigPath, { baseDir: b39Pack, adapterApi })
    const input: FourAgentEligibilityInput = {
      targetAgentId: '1671', battle: '2026-12-03/Battle 39',
      logSha256: createHash('sha256').update(rawBytes).digest('hex'),
      raw, config, replay, recovery, readiness,
      source: { mode: 'pack', battle: '2026-12-03/Battle 39', dir: b39Pack, packDir: b39Pack, rawPath: b39RawPath, configPath: b39ConfigPath, replayPath: b39ReplayPath, raw, config, replay },
    }
    const bridge = vi.fn()
    const result = predictFourAgentHits(input, { runEngineBridge: bridge })
    const gateIds = result.eligibility.failedGates.map(row => row.id)
    expect(result.eligibility.evidence.observed.some(row => row.id === 'build.bracketed')).toBe(true)
    expect(gateIds).toContain('singleHitIdentity.owner')
    expect(gateIds.some(id => id.startsWith('enemy.') || id.startsWith('strictAdapter'))).toBe(true)
    expect(result).toMatchObject({ eligible: false, predictedDamage: null, hits: [] })
    const fidelity = analyzeFourAgentFidelity(raw, { hitPredictions: { '1671': result } })
    expect(fidelity.agents['1671'].hitPredictionGate).toMatchObject({ eligible: false, accepted: false, predictedDamage: null })
    expect(fidelity.damageAcceptance.allowed).toBe(false)
    expect(bridge).not.toHaveBeenCalled()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupHarness, TRAINING_DUMMY_ENEMY } from '@/test/harness'
import { useResourceCalc } from '@/composables/useResourceCalc'
import { computePanelPhases } from '@/composables/resourceCalc/panelPhases'
import { SECILIA_EX2_MOVE_ID, SECILIA_EX_MOVE_ID } from '@/data/seciliaExMoves'
import {
  SECILIA_ADDITIONAL_STUN_VULN,
  SECILIA_SELF_CRIT_DMG,
  SECILIA_TEAM_CRIT_DMG,
} from '@/mechanics/agents/secilia'
import { extractSkillExecutions } from '@/composables/resourceCalc/helpers'
import {
  adaptRunReplay,
  applyRunReplayToConfigStore,
  assertRunReplayCalculatorReady,
  deriveRunReplayPanels,
  RunReplayModeledRejectionError,
  summarizeAnomalySegmentCoverage,
  type CalculatorConfigPackage,
  type CalculatorReplayPackage,
  type ReplayCharacterInput,
  type ReplayHitRecord,
} from '@/composables/runReplayAdapter'

const neutralResistances = {
  physical: 0, fire: 0, ice: 0, electric: 0, ether: 0, frostfire: 0, auricInk: 0, wind: 0,
}

function character(slot = 0): ReplayCharacterInput {
  return {
    slot,
    agentId: '1611',
    cinemaLevel: 0,
    potentialLevel: null,
    potentialEnabled: false,
    wEngineId: '14161',
    wEngineModLevel: 1,
    driveDisc: {
      fourPieceSetId: '34200',
      twoPieceSetId: '31100',
      thirdTwoPieceSetId: null,
      mainStats: { 4: 'critRate', 5: 'penRatio', 6: 'defPct' },
      subStatAllocation: { critRate: 3 },
    },
  }
}

function config(): CalculatorConfigPackage {
  return {
    format: 'calculator-config/1',
    replayFormat: 'calculator-replay/1',
    EnemyConfig: {
      ...TRAINING_DUMMY_ENEMY,
      kind: 'unknown',
      damageResistances: { ...neutralResistances },
      stunResistances: { ...neutralResistances },
      anomalyResistances: { ...neutralResistances },
      defReduction: { deliverAs: 'perRow', perRowPath: 'enemy.observed.defReductionPerRow' },
    },
    GlobalBuffRow: [],
    CharacterConfig: [character()],
    nullPolicy: { rejectOnModeled: [] },
  }
}

const battle16Team = [
  {
    slot: 0, agentId: '1611', cinemaLevel: 0, potentialLevel: null, potentialEnabled: false,
    wEngineId: '14161', wEngineModLevel: 1,
    driveDisc: {
      fourPieceSetId: '34200', twoPieceSetId: '31100', thirdTwoPieceSetId: null,
      mainStats: { 4: 'critRate', 5: 'penRatio', 6: 'defPct' },
      subStatAllocation: { penFlat: 8, defPct: 17, anomalyProficiency: 3, critRate: 23, defFlat: 5, atkPct: 1, hpFlat: 1, atkFlat: 2 },
    },
  },
  {
    slot: 1, agentId: '1621', cinemaLevel: 0, potentialLevel: null, potentialEnabled: false,
    wEngineId: '13005', wEngineModLevel: 5,
    driveDisc: {
      fourPieceSetId: '34400', twoPieceSetId: '33400', thirdTwoPieceSetId: null,
      mainStats: { 4: 'critRate', 5: 'penRatio', 6: 'energyRegen' },
      subStatAllocation: { penFlat: 2, critRate: 20, critDmg: 9, atkPct: 6, hpPct: 2, anomalyProficiency: 1, hpFlat: 1, defFlat: 2 },
    },
  },
  {
    slot: 2, agentId: '1211', cinemaLevel: 6, potentialLevel: 6, potentialEnabled: true,
    wEngineId: '14121', wEngineModLevel: 5,
    driveDisc: {
      fourPieceSetId: '33400', twoPieceSetId: '31100', thirdTwoPieceSetId: null,
      mainStats: { 4: 'critRate', 5: 'penRatio', 6: 'energyRegen' },
      subStatAllocation: { atkPct: 11, anomalyProficiency: 6, penFlat: 7, critDmg: 14, critRate: 6, defFlat: 1, atkFlat: 3, hpFlat: 2, defPct: 1 },
    },
  },
] as ReplayCharacterInput[]

afterEach(() => vi.unstubAllGlobals())

describe('runReplayAdapter 橘福福raw执行行翻译', () => {
  it('1391013按hit_split与during_stun归一，null ChainAttack归并但手动1391012不混入', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const replay: CalculatorReplayPackage = {
      format: 'calculator-replay/1',
      meta: { durationSeconds: 10 },
      hits: [
        { seq: 1, time_s: 1, damage_owner_id: '1391', moveId: '1391010', during_stun: 'Yes' },
        { seq: 2, time_s: 2, damage_owner_id: '1391', moveId: '1391013', hit_split: 0.2, during_stun: 'Yes' },
        { seq: 3, time_s: 3, damage_owner_id: '1391', moveId: '1391013', hit_split: 0.4, during_stun: 'No' },
        { seq: 4, time_s: 4, damage_owner_id: '1391', moveId: null, attack_tags: 'Fire|ChainAttack', hit_split: 0.04, during_stun: 'Yes' },
        { seq: 5, time_s: 5, damage_owner_id: '1391', moveId: null, attack_tags: 'Fire|ChainAttack', hit_split: 0.04, during_stun: 'No' },
        { seq: 6, time_s: 6, damage_owner_id: '1391', moveId: '1391012', attack_tags: 'AttackQTE|NormalQTE', hit_split: 0.2, during_stun: 'Yes' },
        { seq: 7, time_s: 7, damage_owner_id: '1391', moveId: null, attack_tags: 'Fire', hit_split: 9, during_stun: 'Yes' },
      ],
    }
    const member = adaptRunReplay(pkg, replay).team[0]!
    expect(member.observedMoveCounts).toMatchObject({ '1391010': 1 })
    expect(member.observedMoveCounts?.['1391013']).toBeCloseTo(0.68, 12)
    expect(member.observedMoveInStunCounts?.['1391013']).toBeCloseTo(0.24, 12)
    expect(member.observedMoveCounts?.['1391012']).toBeCloseTo(0.2, 8)
  })
})

  it('1391022只按explicit Rush ID归一并保留raw窗外/窗内，不借ChainAttack凑数', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const replay: CalculatorReplayPackage = {
      format: 'calculator-replay/1',
      meta: { durationSeconds: 10 },
      hits: [
        { seq: 1, time_s: 1, damage_owner_id: '1391', moveId: '1391022', attack_tags: 'AttackNormal|Rush', hit_split: 1, during_stun: 'No' },
        { seq: 2, time_s: 2, damage_owner_id: '1391', moveId: '1391022', attack_tags: 'AttackNormal|Rush', hit_split: 1, during_stun: 'Yes' },
        { seq: 3, time_s: 3, damage_owner_id: '1391', moveId: '1391022', attack_tags: 'AttackNormal|Rush', hit_split: 1, during_stun: 'No' },
        { seq: 4, time_s: 4, damage_owner_id: '1391', moveId: null, attack_tags: 'Fire|ChainAttack', hit_split: 9, during_stun: 'Yes' },
        { seq: 5, time_s: 5, damage_owner_id: '1471', moveId: '1391022', attack_tags: 'AttackNormal|Rush', hit_split: 9, during_stun: 'Yes' },
      ],
    }
    const member = adaptRunReplay(pkg, replay).team[0]!
    expect(member.observedMoveCounts?.['1391022']).toBe(3)
    expect(member.observedMoveInStunCounts?.['1391022']).toBe(1)
    expect(member.observedMoveCounts?.['1391013']).toBe(9)
  })

  it('1391012按四簇hit_split=2.8全窗内，与ChainAttack和手施放4分账', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits: ReplayHitRecord[] = Array.from({ length: 4 }, (_, cluster) => [
      { seq: cluster * 10 + 1, time_s: cluster + 1, damage_owner_id: '1391', moveId: '1391012', attack_tags: 'AttackQTE|NormalQTE', hit_split: 0.1, during_stun: 'Yes' },
      ...Array.from({ length: 3 }, (_, i) => ({ seq: cluster * 10 + 2 + i, time_s: cluster + 1.1 + i * 0.1, damage_owner_id: '1391', moveId: '1391012', attack_tags: 'AttackQTE|NormalQTE', hit_split: 0.2, during_stun: 'Yes' })),
    ]).flat()
    hits.push({ seq: 100, time_s: 10, damage_owner_id: '1391', moveId: null, attack_tags: 'Fire|ChainAttack', hit_split: 0.04, during_stun: 'Yes' })
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391012']).toBeCloseTo(2.8, 8)
    expect(member.observedMoveInStunCounts?.['1391012']).toBeCloseTo(2.8, 8)
    expect(member.observedMoveCounts?.['1391013']).toBeCloseTo(0.04, 8)
  })

  it('1391006只按explicit普通特殊技归一，B35两簇rowCall=2全窗内', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = Array.from({ length: 2 }, (_, cluster) => [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: cluster * 10 + i, time_s: cluster + i * 0.1, damage_owner_id: '1391', moveId: '1391006', attack_tags: 'AttackSpecial|NormalSp', hit_split: 0.125, during_stun: 'Yes' })),
      ...Array.from({ length: 2 }, (_, i) => ({ seq: cluster * 10 + 4 + i, time_s: cluster + 0.5 + i * 0.1, damage_owner_id: '1391', moveId: '1391006', attack_tags: 'AttackSpecial|NormalSp', hit_split: 0.25, during_stun: 'Yes' })),
    ]).flat()
    hits.push(
      { seq: 100, time_s: 10, damage_owner_id: '1391', moveId: '1391007', attack_tags: 'AttackSpecial|ExSp', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 9.5, damage_owner_id: '1471', moveId: '1391006', attack_tags: 'AttackSpecial|NormalSp', hit_split: 9, during_stun: 'Yes' },
    )
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391006']).toBeCloseTo(2, 8)
    expect(member.observedMoveInStunCounts?.['1391006']).toBeCloseTo(2, 8)
  })

  it('1391007 EX保留孤立raw切片，B35 rowCall=3.85=0.5内+3.35外', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 7 }, (_, i) => ({ seq: 10 + i, time_s: 4 + i * 0.1, damage_owner_id: '1391', moveId: '1391007', attack_tags: 'AttackSpecial|ExSp', hit_split: 0.15, during_stun: 'No' })),
      ...Array.from({ length: 10 }, (_, i) => ({ seq: 30 + i, time_s: 5 + i * 0.1, damage_owner_id: '1391', moveId: '1391007', attack_tags: 'AttackSpecial|ExSp', hit_split: 0.2, during_stun: 'No' })),
      ...Array.from({ length: 2 }, (_, i) => ({ seq: 50 + i, time_s: 6 + i * 0.1, damage_owner_id: '1391', moveId: '1391007', attack_tags: 'AttackSpecial|ExSp', hit_split: 0.3, during_stun: i === 0 ? 'Yes' : 'No' })),
      { seq: 60, time_s: 7, damage_owner_id: '1391', moveId: '1391007', attack_tags: 'AttackSpecial|ExSp', hit_split: 0.2, during_stun: 'Yes' },
      { seq: 100, time_s: 7, damage_owner_id: '1391', moveId: '1391006', attack_tags: 'AttackSpecial|NormalSp', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391007']).toBeCloseTo(3.85, 8)
    expect(member.observedMoveInStunCounts?.['1391007']).toBeCloseTo(0.5, 8)
  })

  it('1391005 Basic按raw整数hit翻译，B35=26=4内+22外且不混旋转', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391005', attack_tags: 'AttackNormal|Normal', hit_split: 1, during_stun: 'Yes' })),
      ...Array.from({ length: 22 }, (_, i) => ({ seq: 10 + i, time_s: 2 + i * 0.1, damage_owner_id: '1391', moveId: '1391005', attack_tags: 'AttackNormal|Normal', hit_split: 1, during_stun: 'No' })),
      { seq: 100, time_s: 5, damage_owner_id: '1391', moveId: '1391010', attack_tags: 'AttackNormal|Rush', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 6, damage_owner_id: '1471', moveId: '1391005', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391005']).toBe(26)
    expect(member.observedMoveInStunCounts?.['1391005']).toBe(4)
  })

  it('1391003 Basic第三段保留raw切片，B35=3.2全窗外', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 6 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 0.2, during_stun: 'No' })),
      ...Array.from({ length: 5 }, (_, i) => ({ seq: 10 + i, time_s: 2 + i * 0.1, damage_owner_id: '1391', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 0.3, during_stun: 'No' })),
      ...Array.from({ length: 1 }, (_, i) => ({ seq: 20 + i, time_s: 3 + i * 0.1, damage_owner_id: '1391', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 0.5, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1471', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    const rawCount = hits.filter(hit => hit.damage_owner_id === '1391' && hit.moveId === '1391003').reduce((sum, hit) => sum + hit.hit_split, 0)
    expect(rawCount).toBeCloseTo(3.2, 8)
    expect(member.observedMoveCounts?.['1391003']).toBeCloseTo(rawCount, 8)
    expect(member.observedMoveInStunCounts?.['1391003']).toBe(0)
  })

  it('1391002 Basic第二段按raw整数hit翻译，B35=4全窗外', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391002', attack_tags: 'AttackNormal|Normal', hit_split: 1, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1391', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 5, damage_owner_id: '1471', moveId: '1391002', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391002']).toBe(4)
    expect(member.observedMoveInStunCounts?.['1391002']).toBe(0)
  })

  it('1391001 Basic第一段保留raw 0.4/0.6切片，B35=4全窗外', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391001', attack_tags: 'AttackNormal|Normal', hit_split: 0.4, during_stun: 'No' })),
      ...Array.from({ length: 4 }, (_, i) => ({ seq: 10 + i, time_s: 2 + i * 0.1, damage_owner_id: '1391', moveId: '1391001', attack_tags: 'AttackNormal|Normal', hit_split: 0.6, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1391', moveId: '1391002', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 5, damage_owner_id: '1471', moveId: '1391001', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391001']).toBeCloseTo(4, 8)
    expect(member.observedMoveInStunCounts?.['1391001']).toBe(0)
  })

  it('1391008 冲刺按raw两片0.5翻译，B35=2全外且不混1391022', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391008', attack_tags: 'AttackNormal|Rush', hit_split: 0.5, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1391', moveId: '1391022', attack_tags: 'AttackNormal|Rush', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 5, damage_owner_id: '1471', moveId: '1391008', attack_tags: 'AttackNormal|Rush', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391008']).toBeCloseTo(2, 8)
    expect(member.observedMoveInStunCounts?.['1391008']).toBe(0)
  })

  it('1391011 闪避反击保留0.125/0.25切片，两场rowCall=2全外', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      ...Array.from({ length: 4 }, (_, i) => ({ seq: i, time_s: 1 + i * 0.1, damage_owner_id: '1391', moveId: '1391011', attack_tags: 'AttackNormal|Counter', hit_split: 0.125, during_stun: 'No' })),
      ...Array.from({ length: 6 }, (_, i) => ({ seq: 10 + i, time_s: 2 + i * 0.1, damage_owner_id: '1391', moveId: '1391011', attack_tags: 'AttackNormal|Counter', hit_split: 0.25, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1391', moveId: '1391008', attack_tags: 'AttackNormal|Counter', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 5, damage_owner_id: '1471', moveId: '1391011', attack_tags: 'AttackNormal|Counter', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391011']).toBeCloseTo(2, 8)
    expect(member.observedMoveInStunCounts?.['1391011']).toBe(0)
  })

  it('1391004 Basic第四段B35=1全外，B32零raw不补造', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(1), agentId: '1391' }]
    const hits = [
      { seq: 1, time_s: 1, damage_owner_id: '1391', moveId: '1391004', attack_tags: 'AttackNormal|Normal', hit_split: 0.25, during_stun: 'No' },
      ...Array.from({ length: 6 }, (_, i) => ({ seq: 10 + i, time_s: 2 + i * 0.1, damage_owner_id: '1391', moveId: '1391004', attack_tags: 'AttackNormal|Normal', hit_split: 0.125, during_stun: 'No' })),
      { seq: 100, time_s: 4, damage_owner_id: '1391', moveId: '1391003', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
      { seq: 101, time_s: 5, damage_owner_id: '1471', moveId: '1391004', attack_tags: 'AttackNormal|Normal', hit_split: 9, during_stun: 'Yes' },
    ]
    const member = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits }).team[0]!
    expect(member.observedMoveCounts?.['1391004']).toBeCloseTo(1, 8)
    expect(member.observedMoveInStunCounts?.['1391004']).toBe(0)
    const empty = adaptRunReplay(pkg, { format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits: [] }).team[0]!
    expect(empty.observedMoveCounts?.['1391004']).toBe(0)
    expect(empty.observedMoveInStunCounts?.['1391004']).toBe(0)
  })

describe('runReplayAdapter 三态与 null 契约', () => {
  it('① observed 直接用、derived 标反解值、modeled 标假设值并保留 affectedRows', () => {
    const pkg = config()
    pkg.EnemyConfig.hp = { value: 123456, source: 'observed' }
    pkg.EnemyConfig.defense = { value: 2816, source: 'derived', affectedRows: 1527 }
    pkg.EnemyConfig.bodySize = { value: 'large', source: 'modeled', assumption: 'dummy', affectedRows: 3 }
    pkg.EnemyConfig.stunVuln = { value: null, source: 'modeled', assumption: 'unknown', affectedRows: 9 }

    const result = adaptRunReplay(pkg)
    expect(result.enemy.hp).toBe(123456)
    expect(result.enemy.defense).toBe(2816)
    expect(result.enemy.bodySize).toBe('large')
    expect(result.enemy.stunVuln).toBeNull()
    expect(result.provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'hp', source: 'observed', label: '实测值' }),
      expect.objectContaining({ path: 'defense', source: 'derived', label: '反解值', affectedRows: 1527 }),
      expect.objectContaining({ path: 'bodySize', source: 'modeled', label: '假设值', affectedRows: 3, assumption: 'dummy' }),
    ]))
  })

  it('② rejectOnModeled 只拒绝 modeled，且错误带路径与 affectedRows', () => {
    const pkg = config()
    pkg.nullPolicy = { rejectOnModeled: ['bodySize'] }
    pkg.EnemyConfig.bodySize = { value: 'large', source: 'modeled', assumption: 'dummy', affectedRows: 1745 }
    expect(() => adaptRunReplay(pkg)).toThrowError(RunReplayModeledRejectionError)
    try {
      adaptRunReplay(pkg)
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ issues: [expect.objectContaining({ path: 'bodySize', affectedRows: 1745 })] })
    }

    pkg.EnemyConfig.bodySize = { value: 'large', source: 'observed' }
    expect(adaptRunReplay(pkg).enemy.bodySize).toBe('large')

    // B43 新包把 bodySize 从 modeled 提升为 derived；不能继续要求诊断白名单。
    pkg.EnemyConfig.bodySize = { value: 'large', source: 'derived', affectedRows: 1915 }
    const derived = adaptRunReplay(pkg)
    expect(derived.enemy.bodySize).toBe('large')
    expect(derived.provenance).toContainEqual(expect.objectContaining({ path: 'bodySize', source: 'derived', affectedRows: 1915 }))
  })

  it('②b config-only 的 rejectOnModeled 同样拒绝真实包形态', () => {
    const pkg = config()
    pkg.nullPolicy = { rejectOnModeled: ['bodySize'] }
    pkg.EnemyConfig.bodySize = 'large'
    expect(() => adaptRunReplay(pkg)).toThrow(/bodySize.*假设值.*rejectOnModeled/)
    try {
      adaptRunReplay(pkg, {
        format: 'calculator-replay/1',
        meta: { provenance: { modeled: ['enemy.bodySize'] } },
        openGaps: [{ message: 'modeled value at enemy.bodySize with a non-identifiable split', affectedRows: 1745 }],
      })
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ issues: [expect.objectContaining({ path: 'bodySize', affectedRows: 1745, assumption: expect.stringContaining('enemy.bodySize') })] })
    }
  })

  it('③ null 不变成满潜能、木桩防御或默认抗性，入引擎前显式拒绝未知', () => {
    const pkg = config()
    pkg.EnemyConfig.defense = null
    pkg.EnemyConfig.damageResistances = { ...neutralResistances, ice: { value: null, source: 'modeled', affectedRows: 4 } }
    pkg.CharacterConfig[0].skillLevels = [12, 12, 12, 12, 12, 7, 12]

    const result = adaptRunReplay(pkg)
    expect(result.enemy.defense).toBeNull()
    expect(result.enemy.damageResistances).toMatchObject({ ice: null, fire: 0 })
    expect(result.team[0].potentialLevel).toBeNull()
    expect(result.team[0].potentialEnabled).toBe(false)
    expect(result.team[0].driveDisc.thirdTwoPieceSetId).toBeNull()
    expect(result.team[0].skillLevels).toEqual([12, 12, 12, 12, 12, 7, 12])
    expect(result.inputGaps.join('\n')).toContain('skillLevels 数组未消费')
    expect(() => assertRunReplayCalculatorReady(result)).toThrow(/enemy.defense.*damageResistances.ice|damageResistances.ice.*enemy.defense/)
  })

  it('③b 非 EnemyConfig 扩展与逐行抗性只作诊断，不进 null 计算输入拒绝门', async () => {
    const pkg = config()
    pkg.EnemyConfig.kind = { value: null, source: 'unknown' }
    pkg.EnemyConfig.initialHp = { value: 1000, source: 'derived' }
    pkg.EnemyConfig.finalHp = { value: 40, source: 'observed' }
    const resistanceRows = [{ seq: 1, element: 'Ice', enemyResPct: 0, resMultiplier: 1 }]
    const result = adaptRunReplay(pkg, {
      format: 'calculator-replay/1',
      enemy: { observed: { defReductionPerRow: [], resistancePerRow: resistanceRows } },
    })
    expect(result.enemyDiagnostics).toEqual({
      kind: null, initialHp: 1000, finalHp: 40, resistancePerRow: resistanceRows,
    })
    expect(result.enemyDiagnostics.resistancePerRow).not.toBe(resistanceRows)
    expect(result.enemy).toMatchObject({ kind: null, initialHp: 1000, finalHp: 40 })
    expect(() => assertRunReplayCalculatorReady(result)).not.toThrow()

    const { config: store } = await setupHarness([])
    applyRunReplayToConfigStore(result, store)
    expect(store.enemy).toMatchObject({ kind: null, initialHp: 1000, finalHp: 40 })
  })

  it('④ defReduction 保持 perRow，不取 candidates、不平均、不写成 EnemyConfig 常数', () => {
    const pkg = config()
    pkg.EnemyConfig.defReduction = { identifiable: false, perRowDerivable: true, candidates: [0, 54.01, 74.5], deliverAs: 'perRow', spread: 74.5 }
    const rows = [
      { seq: 1, defReduction: 0, defBase: 952.8 },
      { seq: 2, defReduction: 54.01, defBase: 952.8 },
      { seq: 3, defReduction: null, defBase: 952.8 },
    ]
    const result = adaptRunReplay(pkg, { format: 'calculator-replay/1', enemy: { observed: { defReductionPerRow: rows } } })
    expect(result.defReductionPerRow).toEqual(rows)
    expect(result.defReductionPerRow).not.toBe(rows)
    expect(result.enemy.defReduction).toMatchObject({ deliverAs: 'perRow', candidates: [0, 54.01, 74.5] })
    expect(result.enemy).not.toHaveProperty('defReduction.value')
  })

  it('④b 按声明 perRowPath 读取 full 观测，不回填 enemy.defense', () => {
    const pkg = config()
    pkg.EnemyConfig.defense = null
    pkg.EnemyConfig.defReduction = { deliverAs: 'perRow', perRowPath: 'enemy.observed.defReductionPerRowFull' }
    const rows = [{ seq: 1, enemyDef: 952.8, defReduction: 0, effectiveDef: 629.904 }]
    const result = adaptRunReplay(pkg, {
      format: 'calculator-replay/1',
      enemy: { observed: { defReductionPerRowFull: rows } },
    })
    expect(result.defReductionPerRow).toEqual(rows)
    expect(result.defReductionPerRow).not.toBe(rows)
    expect(result.enemy.defense).toBeNull()
    expect(result.inputGaps.join('\n')).not.toContain('defReductionPerRowFull：未提供')
    expect(() => assertRunReplayCalculatorReady(result)).toThrow(/enemy.defense/)
  })

  it('⑤ P0 actionInstances 只汇总关联覆盖，兼容字符串/数值 castMoveId 并保留空态', () => {
    const result = adaptRunReplay(config(), {
      format: 'calculator-replay/1',
      axis: {
        actionInstances: [
          { instanceId: 'a', agentId: '1371', slot: 0, identityStatus: 'resolved', countUnit: 'resourceSpend', castMoveId: null, fullActionBounds: false, startBasis: 'resource_spend', endBasis: 'last_linked_hit' },
          { instanceId: 'b', agentId: null, slot: null, identityStatus: 'unresolved', countUnit: 'resourceSpend', castMoveId: null, fullActionBounds: false, startBasis: 'resource_spend', endBasis: 'last_linked_hit' },
          { instanceId: 'c', agentId: '1371', slot: 0, identityStatus: 'resolved', countUnit: 'resourceSpend', castMoveId: '1371013', fullActionBounds: true, startBasis: 'animator', endBasis: 'animator' },
          { instanceId: 'd', agentId: '1541', slot: 1, identityStatus: 'resolved', countUnit: 'castInstance', castMoveId: 1541017, fullActionBounds: true, startBasis: 'reader-cast-start', endBasis: 'reader-cast-end' },
        ],
      },
    })
    expect(result.actionAssociations).toEqual({
      total: 4,
      resolved: 3,
      unresolved: 1,
      countUnitExplicit: 4,
      castMoveIdPresent: 2,
      fullActionBounds: 2,
      timeBasisExplicit: 4,
    })
    expect(result.inputGaps.join('\n')).toContain('未接入逐实例执行轴')
  })

  it('⑤b 旧包无 summary.byOwner 时明确 unavailable，不伪造空零摘要', () => {
    const withoutReplay = adaptRunReplay(config())
    const oldPackage = adaptRunReplay(config(), { format: 'calculator-replay/1' })
    for (const result of [withoutReplay, oldPackage]) {
      expect(result.observedOwnerRows).toEqual([])
      expect(result.observedOwnerSummary).toEqual({
        status: 'unavailable', totalDamage: null, hits: null, damage: null,
      })
    }
  })

  it('⑤c observed owner 只取 byOwner，不混 raw attacker，unknown 与小数原样保留', () => {
    const replay: CalculatorReplayPackage = {
      format: 'calculator-replay/1',
      summary: {
        totalDamage: 48182.125,
        byOwner: {
          ObservedOwner: { hits: 2, damage: 100.125 },
          unknown: { hits: 100, damage: 48082 },
        },
      },
      axis: { actionInstances: [{ attacker: 'RawAttackerMustNotBecomeOwner' }] },
    }
    const result = adaptRunReplay(config(), replay)
    expect(result.observedOwnerRows).toEqual([
      { owner: 'ObservedOwner', hits: 2, damage: 100.125 },
      { owner: 'unknown', hits: 100, damage: 48082 },
    ])
    expect(result.observedOwnerRows.some(row => row.owner.includes('RawAttacker'))).toBe(false)
    expect(result.observedOwnerSummary).toEqual({
      status: 'observed', totalDamage: 48182.125, hits: 102, damage: 48182.125,
    })
    expect(replay.summary?.byOwner?.ObservedOwner).toEqual({ hits: 2, damage: 100.125 })
  })

  it('⑤d null owner 指标保留为 null，合计不把未知当 0', () => {
    const result = adaptRunReplay(config(), {
      format: 'calculator-replay/1',
      summary: {
        totalDamage: null,
        byOwner: {
          unknown: { hits: null, damage: null },
          UnresolvedRow: null,
        },
      },
    })
    expect(result.observedOwnerRows).toEqual([
      { owner: 'unknown', hits: null, damage: null },
      { owner: 'UnresolvedRow', hits: null, damage: null },
    ])
    expect(result.observedOwnerSummary).toEqual({
      status: 'observed', totalDamage: null, hits: null, damage: null,
    })
  })
})

describe('runReplayAdapter 2026-11-27 enemy 三块与覆盖率', () => {
  it('⑥ anomaly.base external：fraction -> 百分比，带 source；标定窗口只记 gap', () => {
    const pkg = config()
    pkg.EnemyConfig.anomalyBase = {
      state: 'external', value: 0.2, source: 'public table: boss 2.1', window: null,
      confidence: 'medium', unit: 'fraction', use: 'calculator-input',
    }
    pkg.EnemyConfig.resistanceModifiers = [{ modifier: 'AbnormalResistDeltaModifier_201_Suit_Ability_50431300', use: 'calibration-evidence' }]
    pkg.EnemyConfig.anomalyCoverage = { ratio: 0.797 }
    const result = adaptRunReplay(pkg)
    expect(result.enemy.anomalyResistances).toMatchObject({ physical: 20, fire: 20, wind: 20 })
    expect(result.enemy).not.toHaveProperty('anomalyBase')
    expect(result.enemy).not.toHaveProperty('resistanceModifiers')
    expect(result.provenance).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'anomalyBase', source: 'external', label: '外注值' }),
    ]))
    expect(result.inputGaps.join('\n')).toContain('标定证据')
    expect(() => assertRunReplayCalculatorReady(result)).not.toThrow()
  })

  it('⑦ anomaly.base unavailable：保留 null，不报错、不当 0', async () => {
    const pkg = config()
    pkg.EnemyConfig.anomalyBase = {
      state: 'unavailable', value: null, source: null, window: null, confidence: null,
      unit: 'fraction', use: 'calculator-input', reason: 'no capture column carries enemy anomaly RES',
    }
    const result = adaptRunReplay(pkg)
    expect(result.enemy.anomalyResistances).toBeNull()
    expect(result.inputGaps.join('\n')).toContain('unavailable')
    expect(() => assertRunReplayCalculatorReady(result)).not.toThrow()

    const { config: store } = await setupHarness([])
    store.setResistance('anomaly', 'fire', 33)
    applyRunReplayToConfigStore(result, store)
    // 未知值不写表：不是把 33 变成 0，也不是把 0 当实测。
    expect(store.enemy.anomalyResistances.fire).toBe(33)
  })

  it('实测交互按 agentId 写槽，逐招覆盖在 setAgent 后生效', async () => {
    const { config: store } = await setupHarness([])
    const pkg = config()
    pkg.interactionInputs = [{
      agentId: '1611', slot: 0, member: 'Agent', source: 'observed',
      parryCount: 2, parryNoFollowUpCount: 3, dodgeCounterCount: 4,
    }]
    pkg.comboAlignOverrides = [{
      agentId: '1611', slot: 0, moveId: '1611019', ratio: 0.65,
      source: 'derived', basis: 'synthetic offField/cast',
    }]
    const adapted = adaptRunReplay(pkg)
    applyRunReplayToConfigStore(adapted, store)
    expect(store.team[0].parryCount).toBe(2)
    expect(store.team[0].dodgeCounterCount).toBe(4)
    expect(adapted.interactionOverrides).toEqual([
      { slot: 0, field: 'parryCount', value: 2 },
      { slot: 0, field: 'parryNoFollowUpCount', value: 3 },
      { slot: 0, field: 'dodgeCounterCount', value: 4 },
    ])
    expect(store.getComboAlignOverride(0, '1611019', 0)).toBe(0.65)
    expect(adapted.provenance.find(row => row.path === 'team[0].comboAlign.1611019')?.source).toBe('derived')
  })

  it('交互身份冲突、非法次数和越界合轴率必须拒绝', () => {
    const wrongSlot = config()
    wrongSlot.interactionInputs = [{ agentId: '1611', slot: 1, source: 'observed', parryCount: 1 }]
    expect(() => adaptRunReplay(wrongSlot)).toThrow(/teamOrder slot=1.*CharacterConfig slot=0/)
    const badCount = config()
    badCount.interactionInputs = [{ agentId: '1611', source: 'observed', parryCount: 0.5 }]
    expect(() => adaptRunReplay(badCount)).toThrow(/parryCount 必须是非负整数/)
    const badRatio = config()
    badRatio.comboAlignOverrides = [{ agentId: '1611', moveId: '1611019', ratio: 1.01, source: 'derived' }]
    expect(() => adaptRunReplay(badRatio)).toThrow(/ratio ∈ \[0,1\]/)
  })

  it('⑧ discEffectCoverages 覆盖 31300 4pc 覆盖率，单位 0..100', async () => {
    const pkg = config()
    pkg.discEffectCoverages = { effect_freedom_blues_4pc_anomaly_res: 79.7, other_effect: 150 }
    const result = adaptRunReplay(pkg)
    expect(result.discEffectCoverages).toEqual({
      effect_freedom_blues_4pc_anomaly_res: 79.7,
      other_effect: 100,
    })
    const { config: store } = await setupHarness([])
    applyRunReplayToConfigStore(result, store)
    expect(store.getDiscEffectCoverage('effect_freedom_blues_4pc_anomaly_res')).toBe(79.7)
  })

  it('⑩ 覆盖率必须按 element 取：segments 只有 Fire，ratio 是全属性并集', () => {
    const pkg = config()
    pkg.EnemyConfig.resistanceModifiers = [{
      modifier: 'AbnormalResistDeltaModifier_201_Suit_Ability_50431300',
      holder: 'enemy (main)',
      segments: [
        { element: 'Fire', valuePct: -20, from_s: 12.953, to_s: 112.953, durationS: 100 },
        { element: 'Fire', valuePct: -20, from_s: 116.562, to_s: 221.061, durationS: 104.499 },
      ],
    }]
    pkg.EnemyConfig.anomalyCoverage = { windowSeconds: 204.499, battleSeconds: 256.6, ratio: 0.796956 }
    const result = adaptRunReplay(pkg)
    const summary = summarizeAnomalySegmentCoverage(pkg.EnemyConfig)
    // 逐属性：只有 Fire，其它属性连键都不存在（= 覆盖 0，不是「等于并集」）
    expect(Object.keys(summary.perElement)).toEqual(['Fire'])
    expect(summary.perElement.Fire.seconds).toBeCloseTo(204.499, 3)
    expect(summary.perElement.Fire.share!).toBeCloseTo(0.796956, 5)
    expect(summary.perElement).not.toHaveProperty('Wind')
    expect(summary.unionRatio).toBeCloseTo(0.796956, 6)
    // 措辞必须把「并集」与「本属性覆盖」分开，避免把 79.7% 当风属性的减抗覆盖
    const gap = result.inputGaps.join('\n')
    expect(gap).toContain('Fire')
    expect(gap).toContain('全属性并集')
    expect(gap).toContain('不得套用')
  })

  it('⑨ 只有标定窗口、没有 base：记录 gap，不得把窗口当输入', () => {
    const pkg = config()
    pkg.EnemyConfig.resistanceModifiers = [{ modifier: 'AbnormalResistDeltaModifier_201_Suit_Ability_50431300' }]
    pkg.EnemyConfig.anomalyCoverage = { ratio: 0.862 }
    const result = adaptRunReplay(pkg)
    expect(result.enemy).not.toHaveProperty('resistanceModifiers')
    expect(result.inputGaps.join('\n')).toContain('不是计算器输入')
    expect(result.enemy.anomalyResistances).toMatchObject({ fire: 0, wind: 0 })
  })
})

describe('runReplayAdapter catalog 与引擎集成', () => {
  it('③b PanelValues 由 CharacterConfig+catalog 推导，null+false 不走满潜能默认', async () => {
    const { catalog } = await setupHarness([])
    const pkg = config()
    const result = adaptRunReplay(pkg)
    if (!catalog.catalog) throw new Error('catalog 未加载')
    const panels = deriveRunReplayPanels(result.team, catalog.catalog)
    expect(panels).toHaveLength(1)
    expect(panels[0].outOfCombat.potentialLevel).toBe(1)
    expect(panels[0].outOfCombat.atk).toBeGreaterThan(0)
    expect(result.team[0].potentialLevel).toBeNull()
  })

  it('⑤ 导入 Battle16 配装后 teamTotalDamage 与 replay.summary.totalDamage 同数量级', async () => {
    const { config: store } = await setupHarness([])
    const pkg = config()
    pkg.EnemyConfig = {
      ...pkg.EnemyConfig,
      hp: 3347324928,
      defense: 2816,
      stunValue: 17582.7,
      stunTime: 12.4106,
      stunVuln: 1.8,
      battleTime: 212.1,
      bodySize: { value: 'large', source: 'observed' },
    }
    pkg.nullPolicy = { rejectOnModeled: ['bodySize'] }
    pkg.CharacterConfig = battle16Team
    const replayTotal = 108052361

    const adapted = adaptRunReplay(pkg)
    applyRunReplayToConfigStore(adapted, store)
    store.syncTeammateBuffsFromTeam()
    expect(store.team[0].potentialLevel).toBeNull()
    expect(store.team[0].potentialEnabled).toBe(false)
    expect(store.team[0].driveDisc.thirdTwoPieceSetId).toBeNull()

    const calc = useResourceCalc()
    const total = calc.teamTotalDamage.value
    expect(Number.isFinite(total)).toBe(true)
    expect(total).toBeGreaterThan(0)
    expect(Math.abs(Math.log10(total / replayTotal))).toBeLessThan(1)
  }, 30_000)

  it('skillLevelsByType 按 moveId 选实际等级，C3/C5 不重复且旧路径与重放幂等', async () => {
    const { config: store, catalog } = await setupHarness([])
    const levels = { basic: 12, dodge: 12, special: 12, chain: 12, ultimate: 12, core: 7, assist: 12 }
    const withLevels = () => {
      const pkg = config()
      pkg.CharacterConfig = structuredClone(battle16Team)
      for (const row of pkg.CharacterConfig) row.skillLevelsByType = { ...levels }
      return pkg
    }
    const apply = (pkg: CalculatorConfigPackage) => {
      const adapted = adaptRunReplay(pkg)
      applyRunReplayToConfigStore(adapted, store)
      store.syncTeammateBuffsFromTeam()
      return adapted
    }
    const calc = useResourceCalc()
    const read = (slot: number, agentId: string, moveId: string) => {
      const character = calc.resourceResult.value?.characters.find(row => row.slot === slot && row.agentId === agentId)
      const exec = character?.executions.find(row => row.moveId === moveId)
      const row = calc.damagePoolRows.value.find(row => row.slot === slot && row.moveId === moveId)
      if (!exec || !row || row.multiplier === undefined) throw new Error(`缺执行/伤害行 ${slot}/${moveId}`)
      return { skillLevel: exec.skillLevel, multiplier: row.multiplier, count: exec.count }
    }
    const dazePerCount = (slot: number, agentId: string, moveId: string) => {
      const resourceResult = calc.resourceResult.value
      const exec = resourceResult?.characters.find(row => row.slot === slot)?.executions.find(row => row.moveId === moveId)
      const extracted = extractSkillExecutions(slot, agentId, catalog.agentSkillsByAgentMap.get(agentId), resourceResult, catalog, calc.panels.value[slot], store)
      const row = extracted.stunExecs.find(row => row.moveId === moveId)
      if (!exec || !row || exec.count <= 0) throw new Error(`缺失衡行 ${slot}/${moveId}`)
      return row.baseDaze
    }

    const adapted12 = apply(withLevels())
    expect(adapted12.inputGaps.join('\n')).not.toContain('无逐技能等级配置通道')
    expect(store.team[2].skillLevelsByType).toMatchObject({ ultimate: 12, core: 7 })
    const claret12 = read(0, '1611', '1611021')
    const rina12 = read(2, '1211', '1211017')
    const claretDaze12 = dazePerCount(0, '1611', '1611021')
    const claretChain12 = read(0, '1611', '1611020')
    expect(claret12).toMatchObject({ skillLevel: 12 })
    expect(rina12).toMatchObject({ skillLevel: 12 })
    expect(claret12.multiplier).toBeCloseTo(4504.8, 8)

    // 旧 replay 没有显式等级：C0 仍读 Lv12 表，C6 仍走旧 panel.skillLevelBonus=4。
    const legacyPkg = config()
    legacyPkg.CharacterConfig = structuredClone(battle16Team)
    apply(legacyPkg)
    const legacyClaret = read(0, '1611', '1611021')
    const legacyRina = read(2, '1211', '1211017')
    expect(legacyClaret.skillLevel).toBeUndefined()
    expect(legacyClaret.multiplier).toBeCloseTo(claret12.multiplier, 8)
    expect(legacyRina.multiplier / rina12.multiplier).toBeCloseTo(26 / 22, 8)

    const lv1Pkg = withLevels()
    lv1Pkg.CharacterConfig[0].skillLevelsByType!.ultimate = 1
    apply(lv1Pkg)
    const claret1 = read(0, '1611', '1611021')
    const claretDaze1 = dazePerCount(0, '1611', '1611021')
    expect(claret1).toMatchObject({ skillLevel: 1 })
    expect(claret1.multiplier).toBeCloseTo(2252.4, 8)
    expect(claret12.multiplier / claret1.multiplier).toBeCloseTo(2, 8)
    expect(claretDaze12).toBeCloseTo(530.9, 8)
    expect(claretDaze1).toBeCloseTo(530.9 * 22 / 33, 8)
    expect(claretDaze12 / claretDaze1).toBeCloseTo(1.5, 8)
    expect(read(0, '1611', '1611020')).toEqual(claretChain12)
    // 丽娜 raw rank6 + 实际总等级 12 时，倍率仍是 Lv12，不叠加 C5 +4。
    expect(read(2, '1211', '1211017').multiplier).toBeCloseTo(rina12.multiplier, 8)

    const first = {
      total: calc.teamTotalDamage.value,
      rows: calc.damagePoolRows.value.map(row => ({ id: row.id, multiplier: row.multiplier, totalDamage: row.totalDamage })),
    }
    apply(lv1Pkg)
    expect({
      total: calc.teamTotalDamage.value,
      rows: calc.damagePoolRows.value.map(row => ({ id: row.id, multiplier: row.multiplier, totalDamage: row.totalDamage })),
    }).toEqual(first)
    store.setAgent(0, '1611')
    expect(store.team[0].skillLevelsByType).toBeUndefined()
  }, 90_000)

  it('core 等级：B16 缺公开多档数据，core=7 仅留快照且旧路径与双跑零 delta', async () => {
    const { config: store, catalog } = await setupHarness([])
    for (const { agentId } of battle16Team) {
      const agent = catalog.getAgent(agentId)
      expect(agent?.coreSkill.levels, `${agentId} coreSkill 没有可选档`).toEqual([])
      expect(catalog.agentSkillsByAgentMap.get(agentId)?.categories.some(row => row.id === 'core'), `${agentId} agentSkills 没有 core 分类`).toBe(false)
      expect(agent?.combatBuffs.corePassive ?? null, `${agentId} 当前也没有 corePassive 单值效果`).toBeNull()
    }
    const pkgWithCore = (core?: number) => {
      const pkg = config()
      pkg.CharacterConfig = structuredClone(battle16Team)
      if (core !== undefined) {
        for (const row of pkg.CharacterConfig) row.skillLevelsByType = { core }
      }
      return pkg
    }
    const apply = (core?: number) => {
      const adapted = adaptRunReplay(pkgWithCore(core))
      applyRunReplayToConfigStore(adapted, store)
      store.syncTeammateBuffsFromTeam()
      return adapted
    }
    const calc = useResourceCalc()
    const snapshot = () => ({
      total: calc.teamTotalDamage.value,
      rows: calc.damagePoolRows.value.map(row => ({
        id: row.id,
        slot: row.slot,
        moveId: row.moveId,
        multiplier: row.multiplier,
        count: row.count,
        totalDamage: row.totalDamage,
        note: row.note,
      })),
      executions: calc.resourceResult.value?.characters.map(character => ({
        slot: character.slot,
        agentId: character.agentId,
        rows: character.executions.map(row => ({
          moveId: row.moveId,
          multiplier: row.damageMultiplier,
          skillLevel: row.skillLevel,
          count: row.count,
        })),
      })),
    })
    const legacyAdapted = apply()
    const legacy = snapshot()
    expect(legacyAdapted.inputGaps.join('\n')).not.toContain('skillLevelsByType.core')
    const adapted7 = apply(7)
    const seven = snapshot()
    expect(store.team.map(row => row.skillLevelsByType?.core)).toEqual([7, 7, 7])
    const coreGaps = adapted7.inputGaps.filter(row => row.startsWith('skillLevelsByType.core'))
    expect(coreGaps).toHaveLength(3)
    for (const { agentId, slot } of battle16Team) expect(coreGaps.join('\n')).toContain(`${agentId}#slot${slot}`)
    const legacyDelta = seven.total - legacy.total
    expect(legacyDelta, '只增加 core 快照不得改变旧引擎输出').toBe(0)
    expect(seven).toEqual(legacy)
    const adapted7Again = apply(7)
    const sevenAgain = snapshot()
    expect(adapted7Again.inputGaps).toEqual(adapted7.inputGaps)
    expect(sevenAgain, '同输入双跑必须逐字段一致').toEqual(seven)
    const adapted1 = apply(1)
    const one = snapshot()
    const coreOneDelta = one.total - seven.total
    expect(coreOneDelta, 'core=1/7 都无公开档位可消费，不能伪造效果').toBe(0)
    expect(one).toEqual(seven)
    expect(adapted1.inputGaps.filter(row => row.startsWith('skillLevelsByType.core'))).toHaveLength(3)
    console.log(`[skill-level-core-passive] B16 total=${seven.total} legacyDelta=${legacyDelta} core1vs7Delta=${coreOneDelta} rows=${seven.rows.length} coreGaps=${coreGaps.length}`)
  }, 90_000)
})

describe('runReplayAdapter 真实 EX hit/cast → 1671 面板门控', () => {
  async function fixture() {
    const { config: store, catalog } = await setupHarness([{ agentId: '1081' }, { agentId: '1671' }])
    const pkg = config()
    pkg.CharacterConfig = JSON.parse(JSON.stringify(store.team)) as ReplayCharacterInput[]
    const replay: CalculatorReplayPackage = {
      format: 'calculator-replay/1',
      meta: { durationSeconds: 100, provenance: { derived: [], modeled: [] } },
      team: [
        { slot: 0, agentId: '1081', member: 'Anby' },
        { slot: 1, agentId: '1671', member: 'Secilia d7b40' },
      ],
    }
    const read = (adapted: ReturnType<typeof adaptRunReplay>) => {
      const phases = computePanelPhases(1, store, catalog, undefined, undefined, undefined, adapted.sourcePanelWindows)!
      return {
        critDmg: phases.inCombat.critDmg - phases.outOfCombat.critDmg,
        stun: phases.inCombat.stunDmgMultiplierBonus - phases.outOfCombat.stunDmgMultiplierBonus,
      }
    }
    return { pkg, replay, read }
  }

  const exHit = (moveId: string, time_s: number, owner: string | null = '1671') => ({
    moveId, time_s, damage_owner_id: owner, attacker: 'Secilia d7b40',
  })
  const exCast = (moveId: string, time_s: number) => ({
    moveId, time_s, agentId: '1671', sourceSlot: 1, attacker: 'Secilia d7b40',
  })
  const ex1Approximate = {
    critDmg: SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG,
    stun: SECILIA_ADDITIONAL_STUN_VULN,
  }
  const castOnlyApproximate = { critDmg: ex1Approximate.critDmg, stun: 0 }
  const hitOnlyApproximate = { critDmg: 0, stun: SECILIA_ADDITIONAL_STUN_VULN }
  const closed = { critDmg: 0, stun: 0 }

  it('缺快照保持独立 unavailable；完整空快照=[]，actionInstances 不伪造 cast', async () => {
    const { pkg, replay, read } = await fixture()
    const unavailable = adaptRunReplay(pkg, replay, 130)
    expect(unavailable.sourceHitWindowStatus).toBe('unavailable')
    expect(unavailable.sourceHitWindows).toBeUndefined()
    expect(unavailable.sourceHitWindowGap).toContain('没有完整命中快照')
    expect(unavailable.sourceCastWindowStatus).toBe('unavailable')
    expect(unavailable.sourceCastWindows).toBeUndefined()
    expect(unavailable.sourceCastWindowGap).toContain('没有完整发动快照')
    expect(read(unavailable)).toEqual(ex1Approximate)
    const actionOnly = adaptRunReplay(pkg, {
      ...replay,
      hits: [],
      axis: { actionInstances: [{ castMoveId: 1671011, start_s: 129, end_s: 129.5 }] },
    }, 130)
    expect(actionOnly.sourceHitWindows).toEqual([])
    expect(actionOnly.sourceCastWindows).toBeUndefined()
    expect(actionOnly.sourceCastWindowStatus).toBe('unavailable')
    expect(read(actionOnly)).toEqual(castOnlyApproximate)
    const empty = adaptRunReplay(pkg, { ...replay, hits: [], casts: [] }, 130)
    expect(empty.sourceHitWindowStatus).toBe('complete')
    expect(empty.sourceCastWindowStatus).toBe('complete')
    expect(empty.sourceHitWindows).toEqual([])
    expect(empty.sourceCastWindows).toEqual([])
    expect(empty.sourcePanelWindows).toEqual([])
    expect(read(empty)).toEqual(closed)
  }, 120_000)

  it('EX1 多段 hit/cast 各取最后时点；cast 刷新30s，hit 保留40s边界', async () => {
    const { pkg, replay, read } = await fixture()
    const withEx1 = {
      ...replay,
      hits: [exHit(SECILIA_EX_MOVE_ID, 90), exHit(SECILIA_EX_MOVE_ID, 100)],
      casts: [exCast(SECILIA_EX_MOVE_ID, 80), exCast(SECILIA_EX_MOVE_ID, 100)],
    }
    for (const now of [129.999, 130]) {
      const adapted = adaptRunReplay(pkg, withEx1, now)
      expect(adapted.sourceHitWindows).toEqual([{ sourceSlot: 1, moveId: SECILIA_EX_MOVE_ID, lastHitAt: 100, currentCombatTime: now }])
      expect(adapted.sourceCastWindows).toEqual([{ kind: 'cast', sourceSlot: 1, moveId: SECILIA_EX_MOVE_ID, lastCastAt: 100, currentCombatTime: now }])
      expect(read(adapted)).toEqual(ex1Approximate)
    }
    expect(read(adaptRunReplay(pkg, withEx1, 130.001))).toEqual(hitOnlyApproximate)
    expect(read(adaptRunReplay(pkg, withEx1, 140))).toEqual(hitOnlyApproximate)
    expect(read(adaptRunReplay(pkg, withEx1, 140.001))).toEqual(closed)
    const refreshed = { ...withEx1, casts: [...withEx1.casts, exCast(SECILIA_EX_MOVE_ID, 129)] }
    expect(read(adaptRunReplay(pkg, refreshed, 130))).toEqual(ex1Approximate)
    expect(adaptRunReplay(pkg, refreshed, 130).sourceCastWindows).toEqual([{ kind: 'cast', sourceSlot: 1, moveId: SECILIA_EX_MOVE_ID, lastCastAt: 129, currentCombatTime: 130 }])
    expect(read(adaptRunReplay(pkg, refreshed, 130.001))).toEqual(ex1Approximate)
    expect(read(adaptRunReplay(pkg, refreshed, 159.001))).toEqual(closed)
  }, 120_000)

  it('EX2 cast 无 hit 也开30s暴伤；EX2 hit 只开40s易伤，未来事件不提前开窗', async () => {
    const { pkg, replay, read } = await fixture()
    const withEx2 = { ...replay, hits: [exHit(SECILIA_EX2_MOVE_ID, 100)], casts: [exCast(SECILIA_EX2_MOVE_ID, 100)] }
    expect(read(adaptRunReplay(pkg, withEx2, 130))).toEqual(ex1Approximate)
    for (const now of [130.001, 140]) expect(read(adaptRunReplay(pkg, withEx2, now))).toEqual(hitOnlyApproximate)
    expect(read(adaptRunReplay(pkg, withEx2, 140.001))).toEqual(closed)
    const future = adaptRunReplay(pkg, withEx2, 99.999)
    expect(future.sourceHitWindows).toEqual([])
    expect(future.sourceCastWindows).toEqual([])
    expect(read(future)).toEqual(closed)
    const castWithoutHit = adaptRunReplay(pkg, { ...replay, hits: [], casts: [exCast(SECILIA_EX2_MOVE_ID, 100)] }, 130)
    expect(castWithoutHit.sourceHitWindows).toEqual([])
    expect(read(castWithoutHit)).toEqual(castOnlyApproximate)
    const hitWithoutCast = adaptRunReplay(pkg, { ...replay, hits: [exHit(SECILIA_EX2_MOVE_ID, 100)], casts: [] }, 130)
    expect(hitWithoutCast.sourceCastWindows).toEqual([])
    expect(read(hitWithoutCast)).toEqual(hitOnlyApproximate)
  }, 120_000)

  it('缺 cast/缺 hit 独立降级；attacker、skill 前缀与坏时点不能伪造 cast', async () => {
    const { pkg, replay, read } = await fixture()
    const missingHit = adaptRunReplay(pkg, { ...replay, casts: [] }, 130)
    expect(missingHit.sourceHitWindows).toBeUndefined()
    expect(missingHit.sourceCastWindows).toEqual([])
    expect(read(missingHit)).toEqual(hitOnlyApproximate)
    const attackerOnly = { ...exCast(SECILIA_EX_MOVE_ID, 100), agentId: null, sourceSlot: null }
    const skillPrefixOnly = { ...attackerOnly, moveId: null, skill_id: 1671011 }
    for (const cast of [attackerOnly, skillPrefixOnly]) {
      const adapted = adaptRunReplay(pkg, { ...replay, hits: [], casts: [cast] }, 130)
      expect(adapted.sourceCastWindowStatus).toBe('unavailable')
      expect(adapted.sourceCastWindows).toBeUndefined()
      expect(adapted.sourceCastWindowGap).toContain('attacker 与 skill 前缀不补身份')
      expect(read(adapted)).toEqual(castOnlyApproximate)
    }
    const badTime = adaptRunReplay(pkg, { ...replay, hits: [], casts: [{ ...exCast(SECILIA_EX_MOVE_ID, 100), time_s: null }] }, 130)
    expect(badTime.sourceCastWindows).toBeUndefined()
    expect(badTime.sourceCastWindowGap).toContain('缺有效 time_s')
    const conflict = adaptRunReplay(pkg, { ...replay, hits: [], casts: [{ ...exCast(SECILIA_EX_MOVE_ID, 100), agentId: '1081' }] }, 130)
    expect(conflict.sourceCastWindows).toBeUndefined()
    expect(read(conflict)).toEqual(castOnlyApproximate)
  }, 120_000)

  it('EX hit 来源不能唯一映射或角色被过滤时保持 unavailable；精确 attacker-member 仍只服务 hit', async () => {
    const { pkg, replay, read } = await fixture()
    const unresolved = adaptRunReplay(pkg, { ...replay, team: [{ agentId: '1081' }, { agentId: '1671' }], hits: [exHit(SECILIA_EX_MOVE_ID, 100, null)], casts: [] }, 130)
    expect(unresolved.sourceHitWindowStatus).toBe('unavailable')
    expect(unresolved.sourceHitWindows).toBeUndefined()
    expect(unresolved.sourceHitWindowGap).toContain('不能唯一定位')
    expect(read(unresolved)).toEqual(hitOnlyApproximate)
    const exactAlias = adaptRunReplay(pkg, {
      ...replay,
      team: [{ slot: 0, agentId: '1081', member: 'Anby' }, { slot: 1, agentId: '1671', member: 'Secilia d7b40' }],
      hits: [exHit(SECILIA_EX_MOVE_ID, 100, null)],
      casts: [],
    }, 130)
    expect(exactAlias.sourceHitWindows).toEqual([{ sourceSlot: 1, moveId: SECILIA_EX_MOVE_ID, lastHitAt: 100, currentCombatTime: 130 }])
    expect(read(exactAlias)).toEqual(hitOnlyApproximate)
    const filteredPkg = structuredClone(pkg)
    filteredPkg.CharacterConfig = filteredPkg.CharacterConfig.filter(row => row.agentId !== '1671')
    const filtered = adaptRunReplay(filteredPkg, { ...replay, hits: [exHit(SECILIA_EX_MOVE_ID, 100)], casts: [] }, 130)
    expect(filtered.sourceHitWindowStatus).toBe('unavailable')
    expect(filtered.sourceHitWindows).toBeUndefined()
    expect(filtered.sourceHitWindows).not.toEqual([])
    const filteredReplay = adaptRunReplay(pkg, { ...replay, team: [{ slot: 0, agentId: '1081', member: 'Anby' }], hits: [], casts: [] }, 130)
    expect(filteredReplay.sourceHitWindowStatus).toBe('unavailable')
    expect(filteredReplay.sourceHitWindows).toBeUndefined()
    expect(filteredReplay.sourceHitWindowGap).toContain('角色过滤')
    expect(filteredReplay.sourceCastWindowStatus).toBe('unavailable')
    expect(filteredReplay.sourceCastWindows).toBeUndefined()
    expect(filteredReplay.sourceCastWindowGap).toContain('角色过滤')
  }, 120_000)
})

describe('runReplayAdapter 般岳实战 ledger 同态翻译', () => {
  it('从 raw cast 而非付费实例数派生地动八次，并保留窗内外与资源账', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(0), agentId: '1471', cinemaLevel: 6 }]
    const hits = Array.from({ length: 8 }, (_, i) => ({
      seq: i + 1, time_s: i + 1, damage_owner_id: '1471', moveId: '1471013',
      target: 'enemy (main)', damage: 100, hit_split: 1, during_stun: i === 3 ? 'Yes' : 'No',
    }))
    const replay = {
      format: 'calculator-replay/1', meta: { durationSeconds: 10 }, hits,
      axis: {
        actionInstances: hits.slice(0, 6).map((hit, i) => ({
          instanceId: 'paid-' + i, category: 'exSpecial', owner: 'Banyue', moveId: '1471013',
          start_s: hit.time_s, hitSeqs: [hit.seq], resource: { resource: 'Adrenaline', change: -20 },
        })),
        resources: { Banyue: { Adrenaline: { spend: 160 }, CurAngerValue: { income: 120 } } },
        resourceEvents: [
          { member: 'Banyue', resource: 'Adrenaline', change: 0.25 },
          { member: 'Banyue', resource: 'Adrenaline', change: 20 },
        ],
      },
      ledger: { byMember: { Banyue: { Adrenaline: { income: { total: 100 } } } } },
    } as unknown as CalculatorReplayPackage
    const member = adaptRunReplay(pkg, replay).team[0]!
    expect(member.banyueReplay).toMatchObject({
      flashIncome: 100, furyIncome: 120, totalSpend: 160, axisSpend: 20,
      axisEx: { lunDao: 0, shiZiHouNu: 0, diDong: 1, shanYaoNu: 0 },
      outEx: { lunDao: 0, shiZiHouNu: 0, diDong: 7, shanYaoNu: 0 },
    })
  })

  it('generic 非1471与缺原始资源事件都不派生般岳 ledger', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(0), agentId: '1611' }]
    const replay = {
      hits: [{ seq: 1, time_s: 1, damage_owner_id: '1471', moveId: '1471013', target: 'enemy (main)', damage: 100, hit_split: 1, during_stun: 'No' }],
      axis: { actionInstances: [], resources: { Banyue: { Adrenaline: { spend: 20 }, CurAngerValue: { income: 10 } } }, resourceEvents: [] },
      ledger: { byMember: { Banyue: { Adrenaline: { income: { total: 20 } } } } },
    } as unknown as CalculatorReplayPackage
    expect(adaptRunReplay(pkg, replay).team[0]!.banyueReplay).toBeUndefined()
    pkg.CharacterConfig = [{ ...character(0), agentId: '1471' }]
    expect(adaptRunReplay(pkg, { ...replay, axis: { ...replay.axis, resourceEvents: undefined } }).team[0]!.banyueReplay).toBeUndefined()
  })
})

describe('runReplayAdapter 般岳1471002实战计数', () => {
  const hits = Array.from({ length: 20 }, (_, i) => ({
    seq: i + 1, time_s: i + 1, damage_owner_id: '1471', moveId: '1471002', skill_id: 1471002,
    attack_tags: 'AttackNormal|Normal', target: 'enemy (main)', damage: 100 + i, hit_split: 1,
    during_stun: i === 3 ? 'Yes' : 'No',
  }))
  const replay = () => ({
    format: 'calculator-replay/1', meta: { durationSeconds: 30 }, hits,
    axis: { actionInstances: [] },
  }) as unknown as CalculatorReplayPackage
  const pkg = () => {
    const value = config()
    value.CharacterConfig = [{
      ...character(0), agentId: '1471',
      observedMoveCounts: { '1471013': 8, '1471021': 4 },
      observedMoveInStunCounts: { '1471021': 4 },
    }]
    return value
  }

  it('完整hit时钟从raw派生总次数与窗内次数，不依赖actionInstances', () => {
    const member = adaptRunReplay(pkg(), replay()).team[0]!
    expect(member.observedMoveCounts).toMatchObject({ '1471002': 20, '1471013': 8, '1471021': 4 })
    expect(member.observedMoveInStunCounts).toMatchObject({ '1471002': 1, '1471021': 4 })
  })

  it('只补缺键，不用raw重复覆盖已有实测计数', () => {
    const value = pkg()
    value.CharacterConfig[0]!.observedMoveCounts = { '1471002': 7, '1471013': 8, '1471021': 4 }
    value.CharacterConfig[0]!.observedMoveInStunCounts = { '1471002': 0.5, '1471021': 4 }
    const member = adaptRunReplay(value, replay()).team[0]!
    expect(member.observedMoveCounts).toMatchObject({ '1471002': 7, '1471013': 8, '1471021': 4 })
    expect(member.observedMoveInStunCounts).toMatchObject({ '1471002': 0.5, '1471021': 4 })
  })

  it('非1471、缺时钟或Basic身份不完整都fail-closed', () => {
    const other = pkg()
    other.CharacterConfig = [{ ...character(0), agentId: '1611' }]
    expect(adaptRunReplay(other, replay()).team[0]!.observedMoveCounts?.['1471002']).toBeUndefined()
    const missingClock = replay()
    missingClock.hits = hits.map((hit, i) => i === 0 ? { ...hit, time_s: null } : hit)
    expect(adaptRunReplay(pkg(), missingClock).team[0]!.observedMoveCounts?.['1471002']).toBeUndefined()
    const missingIdentity = replay()
    missingIdentity.hits = hits.map((hit, i) => i === 0 ? { ...hit, moveId: null } : hit)
    const member = adaptRunReplay(pkg(), missingIdentity).team[0]!
    expect(member.observedMoveCounts?.['1471002']).toBeUndefined()
    expect(member.observedMoveInStunCounts?.['1471002']).toBeUndefined()
  })
})

describe('runReplayAdapter 橘福福虎啸精确接触时序', () => {
  it('把PotEffect前的完整窗外EX片段和首虎釜contact放进team并自然写入store', async () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(0), agentId: '1391' }]
    const replay = {
      format: 'calculator-replay/1', meta: { durationSeconds: 10 },
      hits: [
        { seq: 1, time_s: 1, damage_owner_id: '1391', moveId: '1391007', hit_split: 0.15, during_stun: 'No' },
        { seq: 2, time_s: 1.5, damage_owner_id: '1391', moveId: '1391007', hit_split: 0.2, during_stun: 'No' },
        { seq: 3, time_s: 3, damage_owner_id: '1391', moveId: '1391007', hit_split: 0.3, during_stun: 'No' },
        { seq: 4, time_s: 5, damage_owner_id: '1391', moveId: '1391013', hit_split: 0.2, during_stun: 'No' },
        { seq: 5, time_s: 6, damage_owner_id: '1391', moveId: '1391007', hit_split: 0.35, during_stun: 'No' },
      ],
      buffSpans: [{ buff: 'Jufufu_PotEffectModifier (Ju Fufu)', holder: 'Ju Fufu', start_s: 2, end_s: 8 }],
    } as unknown as CalculatorReplayPackage
    const adapted = adaptRunReplay(pkg, replay)
    const expected = {
      precision: 'observedHitContacts',
      tigerRoarActivationMs: 2000,
      preTigerRoarExSpecial: { moveId: '1391007', startMs: 1000, endMs: 1500, hitSplit: 0.35, hitSeqs: [1, 2] },
      firstTigerChainContact: { moveId: '1391013', startMs: 5000, endMs: 5000, hitSplit: 0.2, hitSeq: 4 },
    }
    expect(adapted.team[0]!.jufufuObservedTigerRoarTiming).toEqual(expected)
    const { config: store } = await setupHarness([])
    applyRunReplayToConfigStore(adapted, store)
    expect(store.team[0]!.jufufuObservedTigerRoarTiming).toEqual(expected)
  })

  it('缺激活、首chain、hitSplit或前置窗外证据时保持unavailable', () => {
    const pkg = config()
    pkg.CharacterConfig = [{ ...character(0), agentId: '1391' }]
    const base = {
      format: 'calculator-replay/1', meta: { durationSeconds: 10 },
      hits: [
        { seq: 1, time_s: 1, damage_owner_id: '1391', moveId: '1391007', hit_split: 1, during_stun: 'No' },
        { seq: 2, time_s: 5, damage_owner_id: '1391', moveId: '1391013', hit_split: 0.2, during_stun: 'No' },
      ],
      buffSpans: [{ buff: 'Jufufu_PotEffectModifier (Ju Fufu)', holder: 'Ju Fufu', start_s: 2, end_s: 8 }],
    } as unknown as CalculatorReplayPackage
    const cases = [
      { ...base, buffSpans: undefined },
      { ...base, hits: [base.hits![0]!] },
      { ...base, hits: [{ ...base.hits![0]!, hit_split: undefined }, base.hits![1]!] },
      { ...base, hits: [{ ...base.hits![0]!, during_stun: 'Yes' }, base.hits![1]!] },
      { ...base, buffSpans: [{ ...base.buffSpans![0]!, start_s: 6 }] },
    ]
    for (const replay of cases) expect(adaptRunReplay(pkg, replay).team[0]!.jufufuObservedTigerRoarTiming).toBeUndefined()
  })
})

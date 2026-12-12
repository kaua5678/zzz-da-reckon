/**
 * 塞西莉亚 / Secilia（1671·风·支援，妄想天使）—— base 3.5.1 / D21079778。
 * 原文证据：data/raw/gachabase/1671.json + data/recordings/1671.json；
 * nanoka 3.5.1+21067791 仅作旧版交叉核对。C4/C6 均为 (Test1) 占位，不猜机制。
 *
 * 3.5.1 热更：全队攻击 200 + 初始暴击超 50 每点 20（额外 1000 封顶）；
 * EX1 每次 3 次追加机会、命中 CD 10s，EX1 +3 资源，追加发动 +1；
 * EX2 仅在资源满入口发动，副歌固定 18s；耗点附伤 450%、CD 2s。
 * EX1/EX2 发动给全队暴伤 20%（Lv12），自身再 20%，50s；额外能力失衡易伤 20%/50s、
 * 进场能量补到 80，并将初始暴击超 50 部分按每点 2 转为自身异常掌控（100 封顶）。
 * C1 核心全队攻击总量 ×1.3，全队增益期间全队增伤 15%、自身额外 15%；C2 全队攻击无视 15% 直伤抗性。
 *
 * 明确未建模：净化后增伤（缺净化事件窗）、终结技喧响（base/nanoka 文本冲突）、
 * EX2 帷幕次数（未物化，重复关旧幕零数值变化）、协同普攻（缺次数/CD 通道）。
 * 耗点附伤仍要求副歌，新增前台[强攻]以队伍强攻存在作聚合门控；副歌外独立触发语义待用户裁决。
 */
import type {
  AgentCharConfigInput, AgentMechanicModule, AgentNextRoundFeedbackInput, AgentPanelInput,
  AgentResourceInput, AgentResourceSectionsInput, AgentTeamConfigInput, AgentTeamPanelEffectInput,
  SourceCastWindow, SourceHitEventWindow, SourceHitWindow,
} from '../types'
import type { CharacterResourceResult } from '@/types/resource/agentResources'
import type { SpecialResourceSection } from '@/types/resource'
import { moduleExecRow, RECOVERY_OFF } from '@/mechanics/moduleExecRow'
import { getRowValue } from '@/data/moveTableQueries'
import { SECILIA_EX2_MOVE_ID, SECILIA_EX_MOVE_ID } from '@/data/seciliaExMoves'
import { outOfCombatStat } from '@/mechanics/initialStat'
import { panelOfSlot } from '@/core/sourcePanels'
import { applyStat } from '@/core/buff'
import { additionalAbilityActiveOf } from '@/core/additionalAbilityActive'
import { cinemaLevelOf } from '@/data/cinemaLevel'
import { cooldownTriggerCap } from '@/mechanics/cooldown'
import { effectiveCombatTime } from '@/core/effectiveTime'
import { mechanicSettingReader } from '@/utils/mechanicSettingCfg'

export const SECILIA_AGENT_ID = '1671'
export const SECILIA_FOLLOW_MOVE_ID = '1671014'
export const SECILIA_COOP_MOVE_IDS = ['1671006', '1671007', '1671008', '1671009', '1671025'] as const
export type SeciliaCoopMoveId = typeof SECILIA_COOP_MOVE_IDS[number]

export const SECILIA_CORE_TEAM_ATK = 200
export const SECILIA_CORE_ATK_PER_CRIT_PCT = 20
export const SECILIA_CORE_CRIT_THRESHOLD = 50
export const SECILIA_CORE_ATK_CAP = 1000
export const SECILIA_TEAM_CRIT_DMG = 20
export const SECILIA_SELF_CRIT_DMG = 20
export const SECILIA_EX1_CRIT_WINDOW_SECONDS = 50
export const SECILIA_ADDITIONAL_STUN_VULN = 20
export const SECILIA_EX_STUN_WINDOW_SECONDS = 50
export const SECILIA_FIELD_ENTRY_ENERGY = 80
const SECILIA_MASTERY_PER_CRIT = 2
const SECILIA_MASTERY_CAP = 100
const SECILIA_C1_CORE_ATK_MULTIPLIER = 1.3
const SECILIA_C1_TEAM_DMG = 15
const SECILIA_C1_SELF_EXTRA_DMG = 15
const SECILIA_C2_DIRECT_RES_IGNORE = 15

export const SECILIA_RESOURCE_MAX = 6
export const SECILIA_RESOURCE_EX_GAIN = 3
export const SECILIA_RESOURCE_FOLLOW_GAIN = 1
export const SECILIA_RESOURCE_CHAIN_GAIN = 0
export const SECILIA_RESOURCE_ULT_GAIN = 0
export const SECILIA_FOLLOW_CHANCES_PER_EX = 3
export const SECILIA_FOLLOW_HIT_CD = 10
export const SECILIA_FOLLOW_DODGE_ASSIST_CD = 5
export const SECILIA_CHORUS_BASE_SECONDS = 18
export const SECILIA_CHORUS_PER_RESOURCE_SECONDS = 0
export const SECILIA_COOP_SEGMENTS = 5
const SECILIA_SECRET_CHORUS_FIXED_SECONDS = 18
export const SECILIA_SPEND_BONUS_MULTIPLIER = 450
export const SECILIA_SPEND_BONUS_CD = 2
const SECILIA_SPEND_BONUS_CD_SECONDS = SECILIA_SPEND_BONUS_CD
const SECILIA_EX_CRIT_WINDOW_SECONDS = SECILIA_EX1_CRIT_WINDOW_SECONDS
const floor0 = (v: number) => Math.max(0, Math.floor(Number.isFinite(v) ? v : 0))
const clamp01 = (v: number | undefined) => Math.max(0, Math.min(1, Number(v ?? 1)))

export interface SeciliaCycleInput {
  exCount: number
  /** 兼容直接重放入口；生产缺省时由 3.5.1 资源账推导。 */
  ex2Count?: number
  ex2CountUpperBound?: number
  chainCount: number
  ultimateCount: number
  battleTime: number
  frontGlanceCoverage?: number
  coopCoverage?: number
  /** 整数失衡窗投影：每次 EX1 至多兑换一次剩余机会。 */
  stunCount?: number
  hasAttackTeammate?: boolean
}

export interface SeciliaCycleResult {
  exCount: number
  ex2Count: number
  ex2CountUpperBound: number
  chainCount: number
  ultimateCount: number
  chancePool: number
  followChances: number
  followDodgeAssistChanceCap: number
  followHitOnlyCap: number
  followDodgeAssistOnlyCap: number
  coopSegments: number
  chanceUnused: number
  chanceLedger: {
    source: { EX01: { casts: number; chancesPerCast: number; gained: number } }
    followUp: number
    coop: number
    unused: number
    total: number
    conserved: boolean
  }
  coopSegmentsByMoveId: Record<SeciliaCoopMoveId, number>
  noteGainBySource: { EX01: number; chain: number; ultimate: number; followUp: number; coop: number }
  noteSourceGainTotal: number
  cooldownSemantics: 'unresolved'
  followCooldownComparison: {
    productionPolicy: 'hit-8s-conservative'
    scenario: 'hit-and-dodge-assist-classes-both-available'
    sharedCD: { assumedCooldownSeconds: number; chanceCap: number }
    independentCD: { hitCooldownSeconds: number; dodgeAssistCooldownSeconds: number; chanceCap: number }
    generalMixedSourceCap: null
  }
  resourceGain: number
  resourceSpend: number
  resourceCleared: number
  resourceHeldEnd: number
  resourceStagedEnd: number
  secretChorusEntries: number
  secretChorusSeconds: number
  spendBonusCount: number
}

/** 3.5.1 内部/直接测试账；旧快照共享的 CharacterResourceResult.seciliaCycle 仍用上方 HEAD 形状。 */
export interface SeciliaCycleResult351 {
  exCount: number
  ex2Count: number
  ex2CountUpperBound: number
  chainCount: number
  ultimateCount: number
  battleTime: number
  chancePool: number
  followChances: number
  followDodgeAssistChanceCap: number
  followHitOnlyCap: number
  followDodgeAssistOnlyCap: number
  followHitChanceCap: number
  followHitTimeCap: number
  followHitProductionCap: number
  followDodgeAssistProductionCap: number
  followGranted: number
  coopBudget: number
  coopSegments: number
  chanceUnused: number
  convertedChanceCount: number
  leftoverChanceConversionCount: number
  chanceLedger: {
    source: { EX01: { casts: number; chancesPerCast: number; gained: number } }
    followUp: number
    coop: number
    converted: number
    unused: number
    total: number
    conserved: boolean
  }
  coopSegmentsByMoveId: Record<SeciliaCoopMoveId, number>
  coopConsumesChances: boolean
  coopGeneratesResource: boolean
  noteGainBySource: {
    EX01: number
    chain: number
    ultimate: number
    followUp: number
    coop: number
    leftoverConversion: number
  }
  noteSourceGainTotal: number
  resourceGainBySource: { EX01: number; follow: number; coop: number; leftoverConversion: number; chain: number; ult: number }
  cooldownSemantics: 'unresolved'
  followCooldownComparison: {
    productionPolicy: 'hit-10s-conservative'
    scenario: 'hit-and-dodge-assist-classes-both-available'
    sharedCD: { assumedCooldownSeconds: number; chanceCap: number }
    independentCD: { hitCooldownSeconds: number; dodgeAssistCooldownSeconds: number; chanceCap: number }
    generalMixedSourceCap: null
    sharedSeconds: number
    seconds5Cap: number
    seconds8Cap: number
    seconds10Cap: number
    productionSeconds: number
    productionAssumption: string
  }
  resourceGain: number
  resourceSpend: number
  resourceCleared: number
  resourceHeldEnd: number
  resourceStagedEnd: number
  resourceStaged: number
  estimatedEntries: number
  secretChorusEntries: number
  secretChorusSeconds: number
  preludeSeconds: number
  stunCount: number
  hasAttackTeammate: boolean
  spendBonusCount: number
  seciliaExEquivalentCount: number
}

export function seciliaTeamAtkBonus(critRate: number): number {
  const overflow = floor0(Math.max(0, critRate - SECILIA_CORE_CRIT_THRESHOLD))
  return SECILIA_CORE_TEAM_ATK + Math.min(SECILIA_CORE_ATK_CAP, overflow * SECILIA_CORE_ATK_PER_CRIT_PCT)
}

function seciliaMasteryBonus(critRate: number): number {
  return Math.min(SECILIA_MASTERY_CAP, floor0(Math.max(0, critRate - 50)) * SECILIA_MASTERY_PER_CRIT)
}

/**
 * @fact 1671/3.5.1聚合计数 近似: EX1=3机会、命中CD10s；每次EX1在每失衡精英窗最多兑换一次剩余机会；资源满即EX2，副歌固定18s。无逐事件时点，先推EX2再排除全副歌覆盖追加 | 据 base3.5.1+21079778原文@2026-12-05 | 验 src/mechanics/__tests__/seciliaBase351.test.ts#资源循环 | 锚 src/mechanics/agents/secilia.ts#computeSeciliaCycle | 信 中
 * 持有上限 6 沿用 Battle9/Battle10 resourceEvents；3.5.1 协同/连携/终结不再产资源。
 */
export function computeSeciliaCycle(input: SeciliaCycleInput): SeciliaCycleResult351 {
  const exCount = floor0(input.exCount)
  const chainCount = floor0(input.chainCount) // 3.5.1 不再给资源，保留读数以暴露旧模型误接。
  const ultimateCount = floor0(input.ultimateCount)
  const battleTime = Math.max(0, Number.isFinite(input.battleTime) ? input.battleTime : 0)
  const stunCount = floor0(input.stunCount ?? 0)
  const hasAttackTeammate = Boolean(input.hasAttackTeammate)
  const coverage = clamp01(input.frontGlanceCoverage)
  const chancePool = exCount * SECILIA_FOLLOW_CHANCES_PER_EX
  const suppliedEx2 = input.ex2Count === undefined ? undefined : floor0(input.ex2Count)
  // 先用完整战斗秒推资源满入口，再排除整段战斗都被副歌覆盖的追加；不做会振荡的迭代回改。
  // 部分覆盖时没有逐事件时点，保留追加 CD 容量近似；这是契约明示的 L2，而非精确时间轴。
  const potentialFollowTimeCap = cooldownTriggerCap(battleTime, SECILIA_FOLLOW_HIT_CD)
  const potentialFollow = Math.min(chancePool, floor0(chancePool * coverage), floor0(potentialFollowTimeCap * coverage))
  const leftoverChanceConversionCount = Math.min(exCount, stunCount)
  const potentialConverted = Math.min(Math.max(0, chancePool - potentialFollow), leftoverChanceConversionCount * SECILIA_FOLLOW_CHANCES_PER_EX)
  const potentialGains = exCount * SECILIA_RESOURCE_EX_GAIN + potentialFollow + potentialConverted
  const ex2Count = suppliedEx2 ?? floor0(potentialGains / SECILIA_RESOURCE_MAX)
  const secretChorusSeconds = Math.min(battleTime, ex2Count * SECILIA_SECRET_CHORUS_FIXED_SECONDS)
  const fullyInChorus = battleTime > 0 && secretChorusSeconds >= battleTime
  const preludeSeconds = fullyInChorus ? 0 : battleTime
  const followHitTimeCap = cooldownTriggerCap(preludeSeconds, SECILIA_FOLLOW_HIT_CD)
  const followChances = fullyInChorus ? 0 : potentialFollow
  const convertedChanceCount = Math.min(Math.max(0, chancePool - followChances), leftoverChanceConversionCount * SECILIA_FOLLOW_CHANCES_PER_EX)

  const noteGainBySource = {
    EX01: exCount * SECILIA_RESOURCE_EX_GAIN,
    chain: chainCount * SECILIA_RESOURCE_CHAIN_GAIN,
    ultimate: ultimateCount * SECILIA_RESOURCE_ULT_GAIN,
    followUp: followChances * SECILIA_RESOURCE_FOLLOW_GAIN,
    coop: 0,
    leftoverConversion: convertedChanceCount,
  }
  const resourceGainBySource = {
    EX01: noteGainBySource.EX01,
    follow: noteGainBySource.followUp,
    coop: 0,
    leftoverConversion: convertedChanceCount,
    chain: noteGainBySource.chain,
    ult: noteGainBySource.ultimate,
  }
  const resourceGain = Object.values(noteGainBySource).reduce((sum, v) => sum + v, 0)
  // 21079778 新增前台[强攻]限定；聚合输入只有队伍是否存在强攻，没有实际前台身份/逐重击时点。
  const spendBonusCount = hasAttackTeammate
    ? Math.min(resourceGain, floor0(secretChorusSeconds / SECILIA_SPEND_BONUS_CD_SECONDS))
    : 0
  const resourceSpend = spendBonusCount
  const resourceHeldEnd = Math.max(0, resourceGain - resourceSpend)
  const chanceUnused = Math.max(0, chancePool - followChances - convertedChanceCount)
  const followDodgeAssistChanceCap = cooldownTriggerCap(preludeSeconds, SECILIA_FOLLOW_DODGE_ASSIST_CD)
  const coopSegmentsByMoveId = Object.fromEntries(SECILIA_COOP_MOVE_IDS.map(id => [id, 0])) as Record<SeciliaCoopMoveId, number>
  const ex2CountUpperBound = input.ex2CountUpperBound === undefined ? ex2Count : Math.max(ex2Count, floor0(input.ex2CountUpperBound))

  return {
    exCount, ex2Count, ex2CountUpperBound, chainCount, ultimateCount, battleTime,
    chancePool,
    followHitOnlyCap: followHitTimeCap,
    followDodgeAssistOnlyCap: followDodgeAssistChanceCap,
    followHitChanceCap: chancePool,
    followHitTimeCap,
    followHitProductionCap: floor0(followHitTimeCap * coverage),
    followDodgeAssistChanceCap,
    followDodgeAssistProductionCap: floor0(followDodgeAssistChanceCap * coverage),
    followGranted: followChances,
    coopBudget: 0,
    followChances,
    coopSegments: 0, // 缺 3.5.1 强攻队友攻击次数/CD，不沿用旧 1 秒一次猜测。
    coopSegmentsByMoveId,
    coopConsumesChances: false,
    coopGeneratesResource: false,
    chanceUnused,
    convertedChanceCount,
    leftoverChanceConversionCount,
    chanceLedger: {
      source: { EX01: { casts: exCount, chancesPerCast: SECILIA_FOLLOW_CHANCES_PER_EX, gained: chancePool } },
      followUp: followChances,
      coop: 0,
      converted: convertedChanceCount,
      unused: chanceUnused,
      total: chancePool,
      conserved: followChances + convertedChanceCount + chanceUnused === chancePool,
    },
    noteGainBySource,
    noteSourceGainTotal: resourceGain,
    resourceGainBySource,
    cooldownSemantics: 'unresolved',
    resourceGain,
    resourceSpend,
    resourceCleared: 0,
    resourceHeldEnd,
    resourceStagedEnd: 0,
    resourceStaged: 0,
    estimatedEntries: ex2Count,
    secretChorusEntries: ex2Count,
    secretChorusSeconds,
    preludeSeconds,
    stunCount,
    hasAttackTeammate,
    spendBonusCount,
    seciliaExEquivalentCount: ex2Count + spendBonusCount,
    followCooldownComparison: {
      productionPolicy: 'hit-10s-conservative',
      scenario: 'hit-and-dodge-assist-classes-both-available',
      sharedCD: { assumedCooldownSeconds: SECILIA_FOLLOW_HIT_CD, chanceCap: followChances },
      independentCD: {
        hitCooldownSeconds: SECILIA_FOLLOW_HIT_CD,
        dodgeAssistCooldownSeconds: SECILIA_FOLLOW_DODGE_ASSIST_CD,
        chanceCap: Math.min(chancePool, followHitTimeCap + followDodgeAssistChanceCap),
      },
      generalMixedSourceCap: null,
      sharedSeconds: preludeSeconds,
      seconds5Cap: followDodgeAssistChanceCap,
      seconds8Cap: floor0(preludeSeconds / 8),
      seconds10Cap: followHitTimeCap,
      productionSeconds: SECILIA_FOLLOW_HIT_CD,
      productionAssumption: '无trigger分解时按攻击命中10s CD；5s只报闪避/支援单来源容量，不冒充混合来源上界',
    },
  }
}

function toLegacySeciliaCycleResult(cycle: SeciliaCycleResult351): SeciliaCycleResult {
  return {
    exCount: cycle.exCount, ex2Count: cycle.ex2Count, ex2CountUpperBound: cycle.ex2CountUpperBound,
    chainCount: cycle.chainCount, ultimateCount: cycle.ultimateCount,
    chancePool: cycle.chancePool, followChances: cycle.followChances,
    followDodgeAssistChanceCap: cycle.followDodgeAssistChanceCap,
    followHitOnlyCap: cycle.followHitOnlyCap, followDodgeAssistOnlyCap: cycle.followDodgeAssistOnlyCap,
    coopSegments: 0, chanceUnused: cycle.chanceUnused,
    chanceLedger: {
      source: cycle.chanceLedger.source,
      followUp: cycle.followChances + cycle.convertedChanceCount,
      coop: 0, unused: cycle.chanceUnused, total: cycle.chancePool,
      conserved: cycle.chanceLedger.conserved,
    },
    coopSegmentsByMoveId: cycle.coopSegmentsByMoveId,
    noteGainBySource: {
      EX01: cycle.noteGainBySource.EX01, chain: 0, ultimate: 0,
      followUp: cycle.noteGainBySource.followUp + cycle.convertedChanceCount, coop: 0,
    },
    noteSourceGainTotal: cycle.resourceGain,
    cooldownSemantics: 'unresolved',
    // 旧快照字面量类型只能标 hit-8；运行值保留真实 hit-10。新消费方不得拿此旧标签推导数值。
    followCooldownComparison: cycle.followCooldownComparison as unknown as SeciliaCycleResult['followCooldownComparison'],
    resourceGain: cycle.resourceGain, resourceSpend: cycle.resourceSpend, resourceCleared: 0,
    resourceHeldEnd: cycle.resourceHeldEnd, resourceStagedEnd: 0,
    secretChorusEntries: cycle.secretChorusEntries, secretChorusSeconds: cycle.secretChorusSeconds,
    spendBonusCount: cycle.spendBonusCount,
  }
}

const settingOf = mechanicSettingReader(() => seciliaMechanic.settings)

function buildSeciliaCharConfig({ cfg, skills, cinemaLevel }: AgentCharConfigInput): void {
  cfg.seciliaCinemaLevel = cinemaLevelOf(cinemaLevel)
  const all = skills.categories.flatMap(c => c.moves)
  cfg.seciliaFollowDamage = getRowValue(all.find(m => m.id === SECILIA_FOLLOW_MOVE_ID), 'damage')
  cfg.seciliaEx2ActionTime = all.find(m => m.id === SECILIA_EX2_MOVE_ID)?.actionTime ?? 0
}

function applySeciliaPanel(_input: AgentPanelInput): void { void _input }

function seciliaExWindowActive(
  windows: readonly (SourceHitEventWindow | SourceCastWindow)[] | undefined,
  sourceSlot: number,
  moveIds: readonly string[],
  durationSeconds: number,
  timeField: 'lastHitAt' | 'lastCastAt',
): boolean {
  if (windows === undefined) return true
  return windows.some(event => {
    if (event.sourceSlot !== sourceSlot || !moveIds.includes(event.moveId)) return false
    const eventAt = timeField === 'lastHitAt'
      ? ('lastHitAt' in event ? event.lastHitAt : Number.NaN)
      : ('lastCastAt' in event ? event.lastCastAt : Number.NaN)
    if (!Number.isFinite(eventAt) || !Number.isFinite(event.currentCombatTime)) return false
    const elapsed = event.currentCombatTime - eventAt
    return elapsed >= 0 && elapsed <= durationSeconds
  })
}

function seciliaHitWindows(windows: readonly SourceHitWindow[] | undefined): readonly SourceHitEventWindow[] | undefined {
  if (windows === undefined || windows.some(event => event.kind === 'hit-unavailable')) return undefined
  return windows.filter((event): event is SourceHitEventWindow => 'lastHitAt' in event)
}

function seciliaCastWindows(windows: readonly SourceHitWindow[] | undefined): readonly SourceCastWindow[] | undefined {
  if (windows === undefined || windows.some(event => event.kind === 'cast-unavailable')) return undefined
  return windows.filter((event): event is SourceCastWindow => 'lastCastAt' in event)
}

// @fact 1671/3.5.1EX窗口 口径: EX1/EX2真实cast刷新50s全队20%暴伤且自身再20%；真实hit刷新50s失衡易伤20%；单类unavailable仅该类保留满覆盖近似，两类完整[]才关闭 | 据 base3.5.1+21079778@2026-12-05 | 验 src/mechanics/__tests__/seciliaBase351.test.ts#强特暴伤 | 锚 src/mechanics/agents/secilia.ts#applySeciliaTeamPanelEffects | 信 确认
function applySeciliaTeamPanelEffects({
  agent, panel, sourcePanels, slot, targetSlot, cinemaLevel, report, sourceHitWindows,
}: AgentTeamPanelEffectInput): void {
  if (agent.id !== SECILIA_AGENT_ID) return
  const cinema = cinemaLevelOf(cinemaLevel)
  const critRate = outOfCombatStat(panelOfSlot(sourcePanels, slot, 'outOfCombat'), 'critRate')
  const baseAtk = seciliaTeamAtkBonus(critRate)
  const atk = baseAtk * (cinema >= 1 ? SECILIA_C1_CORE_ATK_MULTIPLIER : 1)
  applyStat(panel, 'atkFlat', atk, 'flat')
  report?.({ stat: 'atkFlat', value: atk, mode: 'flat' })

  const exCritActive = seciliaExWindowActive(seciliaCastWindows(sourceHitWindows), slot,
    [SECILIA_EX_MOVE_ID, SECILIA_EX2_MOVE_ID], SECILIA_EX_CRIT_WINDOW_SECONDS, 'lastCastAt')
  const exStunActive = seciliaExWindowActive(seciliaHitWindows(sourceHitWindows), slot,
    [SECILIA_EX_MOVE_ID, SECILIA_EX2_MOVE_ID], SECILIA_EX_STUN_WINDOW_SECONDS, 'lastHitAt')
  if (exCritActive) {
    applyStat(panel, 'critDmg', SECILIA_TEAM_CRIT_DMG, 'flat')
    report?.({ stat: 'critDmg', value: SECILIA_TEAM_CRIT_DMG, mode: 'flat' })
    if (targetSlot === slot) {
      applyStat(panel, 'critDmg', SECILIA_SELF_CRIT_DMG, 'flat')
      report?.({ stat: 'critDmg', value: SECILIA_SELF_CRIT_DMG, mode: 'flat' })
    }
  }
  if (additionalAbilityActiveOf(panel) && exStunActive) {
    applyStat(panel, 'stunDmgMultiplierBonus', SECILIA_ADDITIONAL_STUN_VULN, 'flat')
    report?.({ stat: 'stunDmgMultiplierBonus', value: SECILIA_ADDITIONAL_STUN_VULN, mode: 'flat' })
  }
  if (additionalAbilityActiveOf(panel) && targetSlot === slot) {
    const mastery = seciliaMasteryBonus(critRate)
    applyStat(panel, 'anomalyMastery', mastery, 'flat')
    report?.({ stat: 'anomalyMastery', value: mastery, mode: 'flat' })
  }

  if (cinema >= 1 && exCritActive) {
    applyStat(panel, 'dmgBonus', SECILIA_C1_TEAM_DMG, 'flat')
    report?.({ stat: 'dmgBonus', value: SECILIA_C1_TEAM_DMG, mode: 'flat' })
    if (targetSlot === slot) {
      applyStat(panel, 'dmgBonus', SECILIA_C1_SELF_EXTRA_DMG, 'flat')
      report?.({ stat: 'dmgBonus', value: SECILIA_C1_SELF_EXTRA_DMG, mode: 'flat' })
    }
  }
  if (cinema >= 2) {
    applyStat(panel, 'enemyResIgnoreDirect', SECILIA_C2_DIRECT_RES_IGNORE, 'flat')
    report?.({ stat: 'enemyResIgnoreDirect', value: SECILIA_C2_DIRECT_RES_IGNORE, mode: 'flat' })
  }
}

function applySeciliaTeamConfig({ phase, cfg, countStun, team }: AgentTeamConfigInput): void {
  if (phase === 'build') {
    cfg.seciliaHasAttackTeammate = team.some(member => member.slot !== cfg.slot && member.agent?.specialty === 'attack')
    const previousTopUp = Math.max(0, Number(cfg.seciliaEntryEnergyApplied ?? 0))
    const withoutTopUp = Math.max(0, cfg.initialEnergyGift - previousTopUp)
    const topUp = additionalAbilityActiveOf(cfg.panel) ? Math.max(0, SECILIA_FIELD_ENTRY_ENERGY - withoutTopUp) : 0
    cfg.initialEnergyGift = withoutTopUp + topUp
    cfg.seciliaEntryEnergyApplied = topUp
    return
  }
  if (phase === 'converge' && countStun !== undefined) cfg.seciliaStunCount = floor0(countStun)
}

function seciliaCycleInputOf({ cfg, state }: Pick<AgentResourceInput, 'cfg' | 'state'>): SeciliaCycleInput {
  return {
    exCount: state.exSpecialCount,
    ex2Count: cfg.seciliaEx2Count,
    ex2CountUpperBound: cfg.seciliaEx2CountUpperBound,
    chainCount: state.chainCountTotal,
    ultimateCount: state.ultimateCount,
    battleTime: effectiveCombatTime(state, cfg),
    frontGlanceCoverage: settingOf(cfg, 'secilia.frontGlanceCoverage'),
    stunCount: cfg.seciliaStunCount ?? 0,
    hasAttackTeammate: cfg.seciliaHasAttackTeammate ?? false,
  }
}

function patchSeciliaExecutions({ cfg, state, executions }: AgentResourceInput): void {
  const cycle = computeSeciliaCycle(seciliaCycleInputOf({ cfg, state }))
  const ex2Count = floor0(cycle.ex2Count)
  const ex2ActionTime = Math.max(0, Number(cfg.seciliaEx2ActionTime ?? 0))
  if (ex2Count > 0) {
    executions.push(moduleExecRow({
      moveId: SECILIA_EX2_MOVE_ID, moveName: '强化特殊技02', category: 'special', element: 'wind',
      count: ex2Count, actionTime: ex2ActionTime, totalTime: ex2ActionTime * ex2Count,
    }))
  }
  if (cycle.followChances > 0 && Number(cfg.seciliaFollowDamage ?? 0) > 0) {
    executions.push(moduleExecRow({
      moveId: SECILIA_FOLLOW_MOVE_ID, moveName: '追加强化特殊技（前奏状态响应主控行动）',
      category: 'special', element: 'wind', count: floor0(cycle.followChances), ...RECOVERY_OFF,
      timeBucket: 'backstage', autoSplitByStun: true,
      damageMultiplier: Number(cfg.seciliaFollowDamage), damageMultiplierOverride: true,
      skillTableNote: '3.5.1：每次EX1获得3次机会；前奏且不在副歌时响应主控行动，命中触发CD10秒',
    }))
  }
  if (cycle.spendBonusCount > 0) {
    executions.push(moduleExecRow({
      moveId: '1671_spend_bonus', moveName: '个人资源消耗附伤（副歌·重击命中）',
      category: 'special', element: 'wind', count: cycle.spendBonusCount, ...RECOVERY_OFF,
      timeBucket: 'backstage', autoSplitByStun: true,
      damageMultiplier: SECILIA_SPEND_BONUS_MULTIPLIER, damageMultiplierOverride: true,
      skillTableNote: '3.5.1核心被动：副歌内前台[强攻]重击消耗1点个人资源造成450%攻击，2秒内最多一次',
    }))
  }
}

function buildSeciliaResourceResult({ cfg, state }: Pick<AgentResourceInput, 'cfg' | 'state'>): Partial<CharacterResourceResult> {
  return { seciliaCycle: toLegacySeciliaCycleResult(computeSeciliaCycle(seciliaCycleInputOf({ cfg, state }))) }
}

function buildSeciliaResourceSections({ result }: AgentResourceSectionsInput): SpecialResourceSection[] {
  const cycle = result.seciliaCycle
  if (!cycle) return []
  return [{
    id: 'secilia_resource', title: '个人资源循环',
    summary: `资源获取 ${cycle.resourceGain} / 消耗 ${cycle.resourceSpend} / 期末持有 ${cycle.resourceHeldEnd}`,
    rows: [
      { label: '机会（追加+兑换/未用/获得）', value: `${cycle.chanceLedger.followUp}/${cycle.chanceUnused}/${cycle.chancePool}` },
      { label: '个人资源获取', value: String(cycle.resourceGain) },
      { label: '消耗/清空', value: `${cycle.resourceSpend}/0` },
      { label: '副歌状态总时长', value: `${cycle.secretChorusSeconds}s` },
      { label: '协同普攻', value: '未建模：缺3.5.1触发次数/CD通道' },
    ],
  }]
}

function seciliaNextRoundFeedback({ slot, teamResult }: AgentNextRoundFeedbackInput) {
  const own = teamResult.characters.find(ch => ch.slot === slot)
  const cycle = own?.seciliaCycle
  return { seciliaExtraExHitCount: floor0(cycle?.ex2Count ?? 0) + floor0(cycle?.spendBonusCount ?? 0) }
}

export const seciliaMechanic: AgentMechanicModule = {
  id: 'agent:secilia', agentIds: [SECILIA_AGENT_ID], name: '塞西莉亚',
  substatTemplate: { stats: ['critRate', 'atkPct', 'critDmg'] },
  description: '3.5.1 hotfix：核心全队200攻击+每点20/额外1000；EX1三次机会/10s CD，EX2资源满入口与18s副歌；'
    + 'Lv12全队20%暴伤、自身再20%；C1核心攻击×1.3与增益窗增伤，C2直伤无视15%；C4/C6占位。',
  applyPanel: applySeciliaPanel,
  teamPanelEffects: applySeciliaTeamPanelEffects,
  applyTeamConfig: applySeciliaTeamConfig,
  buildCharConfig: buildSeciliaCharConfig,
  patchExecutions: patchSeciliaExecutions,
  buildResourceResult: buildSeciliaResourceResult,
  nextRoundFeedback: seciliaNextRoundFeedback,
  resourceSections: buildSeciliaResourceSections,
  settings: [{
    id: 'secilia.frontGlanceCoverage', label: '塞西莉亚｜前奏状态追加机会覆盖率',
    default: 1, min: 0, max: 1, step: 0.05,
    description: '前奏且不在副歌时主控行动触发追加强化特殊技的比例；每次消耗1次机会。默认100%。',
  }],
}

declare module '@/types/resource/config' {
  interface CharacterOperationConfig {
    seciliaCinemaLevel?: number
    seciliaFollowDamage?: number
    seciliaEx2ActionTime?: number
    /** 兼容直接重放覆盖；生产由computeSeciliaCycle从3.5.1资源账推导。 */
    seciliaEx2Count?: number
    seciliaEx2CountUpperBound?: number
    seciliaEntryEnergyApplied?: number
    seciliaStunCount?: number
    seciliaHasAttackTeammate?: boolean
  }
}

declare module '@/types/resource/agentResources' {
  interface CharacterResourceResult { seciliaCycle?: SeciliaCycleResult }
}

declare module '@/mechanics/types' {
  interface ModuleFeedback {
    seciliaExtraExHitCount?: number
  }
}

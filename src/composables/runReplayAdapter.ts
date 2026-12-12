import { calcPanel, type PanelResult } from '@/core/panel'
import type { CharacterConfig, ConfigModel, EnemyConfig, GlobalBuffRow } from '@/stores/config'
import type { Catalog, DriveDiscConfig, PanelValues } from '@/types/catalog'
import { STANDARD_ENEMY_DEBUFF_ELEMENTS } from '@/utils/damageElements'
import type { ResistanceTable } from '@/utils/enemyDebuffStats'
import type { BanyueObservedReplay, InteractionCountOverride, JufufuObservedTigerRoarTiming } from '@/types/resource'
import type { SourceCastWindow, SourceHitEventWindow, SourceHitWindow } from '@/mechanics/types'
import { SECILIA_EX2_MOVE_ID, SECILIA_EX_MOVE_ID } from '@/data/seciliaExMoves'
import { buildObservedReplayTriggers, type ObservedReplayTriggers, type ReplayTriggerSource } from '@/composables/replayTriggerEvents'
import { LUCIA_ADDITIONAL_ATTACK_MOVE_IDS } from '@/mechanics/timelines/luciaTriggerSemantics'
import { getAgentMechanic } from '@/mechanics/registry'

export { bindRunReplayEnemyPreset } from '@/composables/replayEnemyPreset'
export type { ReplayEnemyPresetBinding, ReplayEnemyPresetBindingResult } from '@/composables/replayEnemyPreset'

/** calculator-replay/1 的证据来源；null 是未知，不是 calculator 默认值。 */
export type ReplayProvenanceSource = 'observed' | 'derived' | 'modeled' | 'external' | 'unknown'

export interface ReplayProvenanceValue<T> {
  value: T
  source: ReplayProvenanceSource
  assumption?: string
  affectedRows?: number | null
}

export interface ReplayDefReductionRow {
  seq?: number
  defReduction?: number | null
  value?: number | null
  [key: string]: unknown
}

export interface ReplayResistanceRow {
  seq?: number
  element?: string
  enemyResPct?: number | null
  resMultiplier?: number | null
  [key: string]: unknown
}

/** 非 EnemyConfig 的包内证据：可保留作诊断，但不进入计算路径或顶替计算输入。 */
export interface ReplayEnemyDiagnostics {
  kind: string | null
  initialHp: number | null
  finalHp: number | null
  resistancePerRow: ReplayResistanceRow[]
}

export interface ReplayNullPolicy {
  rejectOnModeled?: string[]
  potential?: string
}

export interface ReplayDefReduction {
  identifiable?: boolean
  perRowDerivable?: boolean
  candidates?: number[]
  deliverAs?: string
  perRowPath?: string
  spread?: number | null
}

export interface ReplayResistanceTable {
  physical?: ReplayProvenanceValue<number | null> | number | null
  fire?: ReplayProvenanceValue<number | null> | number | null
  ice?: ReplayProvenanceValue<number | null> | number | null
  electric?: ReplayProvenanceValue<number | null> | number | null
  ether?: ReplayProvenanceValue<number | null> | number | null
  frostfire?: ReplayProvenanceValue<number | null> | number | null
  auricInk?: ReplayProvenanceValue<number | null> | number | null
  wind?: ReplayProvenanceValue<number | null> | number | null
}

/**
 * 2026-11-27 起 combat-log.json 的 `enemy.resistances.anomaly.base`。
 *
 * **唯一允许进入计算器的异常抗性来源**：state=external 时 value 是 fraction（0..1），
 * 由公开表注入且必须带 source；state=unavailable 时是未知，不是 0。
 */
export interface ReplayAnomalyBase {
  state?: 'external' | 'unavailable'
  value?: number | null
  source?: string | null
  window?: unknown
  confidence?: string | null
  unit?: string
  use?: string
  reason?: string
}

export type ReplayEnemyInput = {
  [K in Exclude<keyof EnemyConfig, 'damageResistances' | 'stunResistances' | 'anomalyResistances'>]?: EnemyConfig[K] | ReplayProvenanceValue<EnemyConfig[K] | null> | null
} & {
  /** replay 的敌人识别扩展字段，不属于 EnemyConfig。 */
  kind?: string | ReplayProvenanceValue<string | null> | null
  /** 战斗入场/结束的剩余 HP 证据；不是 EnemyConfig.hp（最大 HP）。 */
  initialHp?: EnemyConfig['hp'] | ReplayProvenanceValue<EnemyConfig['hp'] | null> | null
  finalHp?: EnemyConfig['hp'] | ReplayProvenanceValue<EnemyConfig['hp'] | null> | null
  defReduction?: ReplayDefReduction | null
  damageResistances?: ReplayResistanceTable | ResistanceTable | null
  stunResistances?: ReplayResistanceTable | ResistanceTable | null
  anomalyResistances?: ReplayResistanceTable | ResistanceTable | null
  /** 新 enemy 块的唯一计算器输入；缺省 = 没有这块（老日志）。 */
  anomalyBase?: ReplayAnomalyBase | null
  /**
   * 标定证据：窗口内的 -20pp 只用于核对 `anomalyBase`/覆盖率的来源，
   * **不是**计算器输入。适配器只记录一条 inputGap，不把它喂给引擎。
   */
  resistanceModifiers?: unknown
  anomalyCoverage?: unknown
}

export type ReplayCharacterInput = Partial<Omit<CharacterConfig, 'potentialLevel' | 'driveDisc'>> & {
  slot: number
  agentId: string
  cinemaLevel: number
  potentialLevel: number | null
  potentialEnabled: boolean
  wEngineId: string
  wEngineModLevel: number
  driveDisc: Omit<DriveDiscConfig, 'thirdTwoPieceSetId'> & { thirdTwoPieceSetId?: string | null }
  /** skillLevelsByType 是实际总等级（含 C3/C5）；数组快照仅保留，按类型映射才进入公开 store。 */
  skillLevels?: number[]
  skillLevelsByType?: Record<string, number>
}

export interface CalculatorConfigPackage {
  format?: string
  replayFormat?: string
  EnemyConfig: ReplayEnemyInput
  GlobalBuffRow: Array<Partial<GlobalBuffRow>>
  CharacterConfig: ReplayCharacterInput[]
  /**
   * 按 effectId 覆盖驱动盘套装效果的覆盖率（0..100，与 store#setDiscEffectCoverage 同单位）。
   *
   * 31300 自由蓝调 4pc 已经在引擎里建模为 `enemy{attribute}AnomalyResReduction=20` + 覆盖率；
   * 实测覆盖率（B22 79.7% / B27 86.2%）只能改这个滑块，**不能**把 enemy 块里的减抗窗口
   * 再当一次输入（双计）。缺省 = 沿用 catalog 的 `coverage.default`。
   */
  discEffectCoverages?: Record<string, number>
  /** 从 switchIns/casts 观察到的事件次数；agentId 是身份外键，slot 只作交叉校验。 */
  interactionInputs?: ReplayInteractionInput[]
  /** 已确认能被对应模块时间账消费的逐招覆盖；未支持招式只保留测量，不自动写入。 */
  comboAlignOverrides?: ReplayComboAlignOverride[]
  nullPolicy?: ReplayNullPolicy
}

export type ReplayOperationalSource = 'observed' | 'derived'
export interface ReplayInteractionInput {
  agentId: string
  source: ReplayOperationalSource
  slot?: number
  member?: string
  parryCount?: number
  parryNoFollowUpCount?: number
  dodgeCounterCount?: number
}
export interface ReplayComboAlignOverride {
  agentId: string
  moveId: string
  ratio: number
  source: ReplayOperationalSource
  slot?: number
  basis?: string
}
export type AppliedReplayInteractionInput = ReplayInteractionInput & { slot: number }
export type AppliedReplayComboAlignOverride = ReplayComboAlignOverride & { slot: number }

export interface ReplayObservedOwnerMetrics {
  readonly hits?: number | null
  readonly damage?: number | null
}

export interface ReplayObservedOwnerRow {
  /** byOwner 的原始键；unknown 等未知归属原样保留，不从 raw attacker 回填。 */
  readonly owner: string
  readonly hits: number | null
  readonly damage: number | null
}

export interface ReplayObservedOwnerSummary {
  readonly status: 'observed' | 'unavailable'
  /** replay.summary.totalDamage 原值；缺失或 null 时保持 null。 */
  readonly totalDamage: number | null
  /** byOwner 全行 hits 均有数值时的合计；否则为 null，不把未知当 0。 */
  readonly hits: number | null
  /** byOwner 全行 damage 均有数值时的合计；否则为 null，不把未知当 0。 */
  readonly damage: number | null
}

export interface ReplayHitRecord {
  readonly seq?: number | null
  readonly damage_owner_id?: string | number | null
  readonly attacker?: string | null
  readonly sourceSlot?: number | null
  readonly moveId?: string | number | null
  readonly calculatorMoveId?: string | number | null
  readonly skill_id?: string | number | null
  readonly attack_tags?: string | null
  readonly damage?: number | null
  readonly target?: string | null
  readonly hit_split?: number | null
  readonly during_stun?: string | null
  readonly time_s?: number | null
}

export interface ReplayCastRecord {
  /** 明确身份外键；不得从 attacker/member 或 moveId 前缀反推。 */
  readonly agentId?: string | number | null
  readonly sourceSlot?: number | null
  readonly moveId?: string | number | null
  readonly calculatorMoveId?: string | number | null
  readonly skill_id?: string | number | null
  readonly time_s?: number | null
  /** 仅原样输入字段；适配器刻意不读取它定位 cast。 */
  readonly attacker?: string | null
}

export interface ReplayBuffSpanRecord {
  readonly buff?: string | null
  readonly holder?: string | null
  readonly start_s?: number | null
  readonly end_s?: number | null
}

export interface CalculatorReplayPackage {
  format?: string
  summary?: {
    readonly totalDamage?: number | null
    readonly byOwner?: Readonly<Record<string, ReplayObservedOwnerMetrics | null>> | null
  } | null
  team?: ReadonlyArray<{
    readonly slot?: number | null
    readonly agentId?: string | number | null
    readonly member?: string | null
    readonly name?: string | null
  }> | null
  /** calculator-replay 的完整 hit 快照；缺此字段是 unavailable，不是确认零命中。 */
  hits?: readonly ReplayHitRecord[] | null
  /** 完整 cast 快照；只提供 lastCastAt，绝不提供 sourceHitWindows 的命中时刻。 */
  casts?: readonly ReplayCastRecord[] | null
  /** 实测buff跨度；虎啸只读Ju Fufu持有者的PotEffect激活start_s。 */
  buffSpans?: readonly ReplayBuffSpanRecord[] | null
  enemy?: {
    observed?: {
      defReductionPerRow?: ReplayDefReductionRow[]
      resistancePerRow?: ReplayResistanceRow[]
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  meta?: {
    readonly durationSeconds?: number | null
    provenance?: { derived?: string[]; modeled?: string[] }
  }
  openGaps?: Array<Record<string, unknown>>
  axis?: {
    actionInstances?: Array<Record<string, unknown>>
    resources?: Record<string, Record<string, { income?: number | null; spend?: number | null } | null> | null> | null
    resourceEvents?: Array<{ member?: string | null; resource?: string | null; change?: number | null }> | null
  }
  ledger?: {
    byMember?: Record<string, Record<string, { income?: { total?: number | null } | null; spend?: number | null } | null> | null> | null
  } | null
}

export interface ReplayActionAssociationSummary {
  total: number
  resolved: number
  unresolved: number
  countUnitExplicit: number
  castMoveIdPresent: number
  fullActionBounds: number
  timeBasisExplicit: number
}

/** P0 只度量关联覆盖；proxy slot、候选 moveId 与代理时间均不是可执行同轴。 */
export function summarizeReplayActionAssociations(replay?: CalculatorReplayPackage): ReplayActionAssociationSummary {
  const actions = replay?.axis?.actionInstances ?? []
  const nonEmpty = (value: unknown) => typeof value === 'string' && value.length > 0
  const resolved = actions.filter(row => row.identityStatus === 'resolved'
    && nonEmpty(row.agentId) && Number.isInteger(row.slot)).length
  const countUnitExplicit = actions.filter(row => nonEmpty(row.countUnit)).length
  // reader-cast 的 moveId 是数值；资源反推行仍可写字符串或 null，不能用字符串口径把前者漏成 0。
  const castMoveIdPresent = actions.filter(row => nonEmpty(row.castMoveId)
    || (typeof row.castMoveId === 'number' && Number.isInteger(row.castMoveId) && row.castMoveId > 0)).length
  const fullActionBounds = actions.filter(row => row.fullActionBounds === true).length
  const timeBasisExplicit = actions.filter(row => nonEmpty(row.startBasis) && nonEmpty(row.endBasis)).length
  return { total: actions.length, resolved, unresolved: actions.length - resolved, countUnitExplicit, castMoveIdPresent, fullActionBounds, timeBasisExplicit }
}

export interface ReplayProvenanceDiagnostic {
  path: string
  source: ReplayProvenanceSource
  label: '实测值' | '反解值' | '假设值' | '外注值' | '未知'
  affectedRows: number | null
  assumption: string | null
}

export type ReplayEnemyConfig = {
  [K in keyof EnemyConfig]: EnemyConfig[K] | null
} & { defReduction: ReplayDefReduction | null }

export type ReplayCharacterConfig = ReplayCharacterInput

export interface RunReplayAdapterResult {
  enemy: ReplayEnemyConfig
  globalBuffs: Array<Partial<GlobalBuffRow>>
  team: ReplayCharacterConfig[]
  discEffectCoverages: Record<string, number>
  defReductionPerRow: ReplayDefReductionRow[]
  interactionInputs: AppliedReplayInteractionInput[]
  /** 调用方在计算前传给 setInteractionOverrides，结束后清 null；不遗留模块级状态。 */
  interactionOverrides: InteractionCountOverride[]
  comboAlignOverrides: AppliedReplayComboAlignOverride[]
  actionAssociations: ReplayActionAssociationSummary
  readonly observedOwnerRows: readonly ReplayObservedOwnerRow[]
  readonly observedOwnerSummary: ReplayObservedOwnerSummary
  readonly enemyDiagnostics: ReplayEnemyDiagnostics
  /** 纯真实 hit 快照；undefined=unavailable，[]=完整快照确认零 EX hit。 */
  readonly sourceHitWindows: readonly SourceHitEventWindow[] | undefined
  readonly sourceHitWindowStatus: 'complete' | 'unavailable'
  readonly sourceHitWindowGap: string | null
  /** 纯真实 cast 快照；缺 cast 观测绝不填 0，也不借用 hit 时点。 */
  readonly sourceCastWindows: readonly SourceCastWindow[] | undefined
  readonly sourceCastWindowStatus: 'complete' | 'unavailable'
  readonly sourceCastWindowGap: string | null
  /** 直接传给 computePanelPhases 第七参数的 hit/cast 组合快照。 */
  readonly sourcePanelWindows: readonly SourceHitWindow[] | undefined
  /** 完整raw hit时钟；缺seq/time/duration时保持undefined，不借局部行伪造全场。 */
  readonly observedTriggers?: ObservedReplayTriggers
  provenance: ReplayProvenanceDiagnostic[]
  inputGaps: string[]
}

export type ReplaySourceHitWindowEvidence = Pick<RunReplayAdapterResult, 'sourceHitWindows' | 'sourceHitWindowStatus' | 'sourceHitWindowGap'>

function unavailableSourceHitWindows(gap: string): ReplaySourceHitWindowEvidence {
  return { sourceHitWindows: undefined, sourceHitWindowStatus: 'unavailable', sourceHitWindowGap: gap }
}

const SOURCE_PANEL_HIT_MOVE_IDS = new Set([SECILIA_EX_MOVE_ID, SECILIA_EX2_MOVE_ID])
const normalizeReplayMember = (value: unknown) => String(value ?? '').trim().toLowerCase()

// @fact engine:replay/EX命中窗口适配 口径: 仅replay.hits真实EX1/EX2行提供lastHitAt；owner/精确attacker-member/sourceSlot须唯一映射当前队伍，否则unavailable；完整零EX=[]；casts不起窗 | 据 四人拟真实EX命中适配任务@2026-12-04 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#deriveRunReplaySourceHitWindows | 信 高
/** 聚合当前战斗时刻以前、每个来源槽与招式的最后一次真实 EX 命中。 */
export function deriveRunReplaySourceHitWindows(
  team: readonly ReplayCharacterConfig[],
  replay?: CalculatorReplayPackage,
  currentCombatTime?: number,
): ReplaySourceHitWindowEvidence {
  const hits = replay?.hits
  if (!Array.isArray(hits)) return unavailableSourceHitWindows('replay.hits 不可用：没有完整命中快照，不能按零命中处理')
  const sourceTeam = team.filter(row => String(row.agentId).length > 0)
  if (Array.isArray(replay?.team)) {
    const replayAgentIds = new Set(replay.team.map(row => String(row.agentId ?? '')))
    const missing = sourceTeam.filter(row => !replayAgentIds.has(String(row.agentId))).map(row => String(row.agentId))
    if (missing.length) return unavailableSourceHitWindows('replay.team 缺当前角色 ' + missing.join('/') + '：可能经过角色过滤，不能把 hits 空/缺行当确认零命中')
  }
  const now = currentCombatTime ?? replay?.meta?.durationSeconds ?? undefined
  if (now !== undefined && (!Number.isFinite(now) || now < 0)) {
    return unavailableSourceHitWindows('currentCombatTime 必须是非负有限秒数，且与 hits.time_s 使用同一战斗时钟')
  }
  const slotByAgent = new Map(sourceTeam.map(row => [String(row.agentId), row.slot]))
  const agentBySlot = new Map(sourceTeam.map(row => [row.slot, String(row.agentId)]))
  const agentByAlias = new Map<string, string | null>()
  for (const row of replay?.team ?? []) {
    const agentId = row.agentId === null || row.agentId === undefined ? '' : String(row.agentId)
    if (!agentId) continue
    for (const field of ['member', 'name'] as const) {
      const alias = normalizeReplayMember(row[field])
      if (!alias) continue
      if (!agentByAlias.has(alias)) agentByAlias.set(alias, agentId)
      else if (agentByAlias.get(alias) !== agentId) agentByAlias.set(alias, null)
    }
  }
  const resolveSourceSlot = (hit: ReplayHitRecord): number | null => {
    const identities = new Set<string>()
    const owner = hit.damage_owner_id === null || hit.damage_owner_id === undefined ? '' : String(hit.damage_owner_id).trim()
    if (owner) identities.add(owner)
    const alias = normalizeReplayMember(hit.attacker)
    if (alias && agentByAlias.has(alias)) {
      const mapped = agentByAlias.get(alias)
      if (mapped) identities.add(mapped)
      else return null
    }
    if (Number.isInteger(hit.sourceSlot)) {
      const mapped = agentBySlot.get(hit.sourceSlot!)
      if (!mapped) return null
      identities.add(mapped)
    }
    if (identities.size !== 1) return null
    const slot = slotByAgent.get([...identities][0])
    if (slot === undefined) return null
    if (Number.isInteger(hit.sourceSlot) && hit.sourceSlot !== slot) return null
    return slot
  }
  const latest = new Map<string, SourceHitEventWindow>()
  for (const [index, hit] of hits.entries()) {
    const rawMoveId = hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id
    const moveId = rawMoveId === null || rawMoveId === undefined ? '' : String(rawMoveId)
    if (!SOURCE_PANEL_HIT_MOVE_IDS.has(moveId)) continue
    if (now === undefined) return unavailableSourceHitWindows('replay.meta.durationSeconds/currentCombatTime 不可用：EX hit 无法形成同一时钟窗口')
    const lastHitAt = hit.time_s
    if (typeof lastHitAt !== 'number' || !Number.isFinite(lastHitAt)) {
      return unavailableSourceHitWindows('replay.hits[' + index + '] ' + moveId + ' 缺有效 time_s；不得用 cast/起手时刻代替')
    }
    if (lastHitAt > now) continue
    const sourceSlot = resolveSourceSlot(hit)
    if (sourceSlot === null) {
      return unavailableSourceHitWindows('replay.hits[' + index + '] ' + moveId + ' 的 owner/精确 attacker-member/sourceSlot 不能唯一定位当前 CharacterConfig；保持 unavailable，不按角色过滤成 []')
    }
    const key = sourceSlot + ':' + moveId
    const previous = latest.get(key)
    if (!previous || lastHitAt > previous.lastHitAt) latest.set(key, { sourceSlot, moveId, lastHitAt, currentCombatTime: now })
  }
  const sourceHitWindows = [...latest.values()].sort((a, b) => a.sourceSlot - b.sourceSlot || a.moveId.localeCompare(b.moveId))
  return { sourceHitWindows, sourceHitWindowStatus: 'complete', sourceHitWindowGap: null }
}

export type ReplaySourceCastWindowEvidence = Pick<RunReplayAdapterResult, 'sourceCastWindows' | 'sourceCastWindowStatus' | 'sourceCastWindowGap'>

function unavailableSourceCastWindows(gap: string): ReplaySourceCastWindowEvidence {
  return { sourceCastWindows: undefined, sourceCastWindowStatus: 'unavailable', sourceCastWindowGap: gap }
}

// @fact engine:replay/EX发动窗口适配 口径: 仅replay.casts真实EX1/EX2行提供lastCastAt；agentId/sourceSlot须唯一映射当前队伍，attacker与skill前缀不得冒充身份；完整零EX=[]；缺cast=undefined/unavailable | 据 raw1671:970/975发动本招式时原文@2026-12-04 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#deriveRunReplaySourceCastWindows | 信 确认
/** 聚合当前战斗时刻以前、每个来源槽与招式的最后一次真实 EX 发动。 */
export function deriveRunReplaySourceCastWindows(
  team: readonly ReplayCharacterConfig[],
  replay?: CalculatorReplayPackage,
  currentCombatTime?: number,
): ReplaySourceCastWindowEvidence {
  const casts = replay?.casts
  if (!Array.isArray(casts)) return unavailableSourceCastWindows('replay.casts 不可用：没有完整发动快照，不能按零发动处理')
  const sourceTeam = team.filter(row => String(row.agentId).length > 0)
  if (Array.isArray(replay?.team)) {
    const replayAgentIds = new Set(replay.team.map(row => String(row.agentId ?? '')))
    const missing = sourceTeam.filter(row => !replayAgentIds.has(String(row.agentId))).map(row => String(row.agentId))
    if (missing.length) return unavailableSourceCastWindows('replay.team 缺当前角色 ' + missing.join('/') + '：可能经过角色过滤，不能把 casts 空/缺行当确认零发动')
  }
  const now = currentCombatTime ?? replay?.meta?.durationSeconds ?? undefined
  if (now !== undefined && (!Number.isFinite(now) || now < 0)) {
    return unavailableSourceCastWindows('currentCombatTime 必须是非负有限秒数，且与 casts.time_s 使用同一战斗时钟')
  }
  const slotByAgent = new Map(sourceTeam.map(row => [String(row.agentId), row.slot]))
  const agentBySlot = new Map(sourceTeam.map(row => [row.slot, String(row.agentId)]))
  const resolveSourceSlot = (cast: ReplayCastRecord): number | null => {
    const identities = new Set<string>()
    const agentId = cast.agentId === null || cast.agentId === undefined ? '' : String(cast.agentId).trim()
    if (agentId) identities.add(agentId)
    if (Number.isInteger(cast.sourceSlot)) {
      const mapped = agentBySlot.get(cast.sourceSlot!)
      if (!mapped) return null
      identities.add(mapped)
    }
    if (identities.size !== 1) return null
    const slot = slotByAgent.get([...identities][0])
    if (slot === undefined) return null
    if (Number.isInteger(cast.sourceSlot) && cast.sourceSlot !== slot) return null
    return slot
  }
  const latest = new Map<string, SourceCastWindow>()
  for (const [index, cast] of casts.entries()) {
    const rawMoveId = cast.moveId ?? cast.calculatorMoveId ?? cast.skill_id
    const moveId = rawMoveId === null || rawMoveId === undefined ? '' : String(rawMoveId)
    if (!SOURCE_PANEL_HIT_MOVE_IDS.has(moveId)) continue
    if (now === undefined) return unavailableSourceCastWindows('replay.meta.durationSeconds/currentCombatTime 不可用：EX cast 无法形成同一时钟窗口')
    const lastCastAt = cast.time_s
    if (typeof lastCastAt !== 'number' || !Number.isFinite(lastCastAt)) {
      return unavailableSourceCastWindows('replay.casts[' + index + '] ' + moveId + ' 缺有效 time_s；不得用 hit/资源扣费时刻代替')
    }
    if (lastCastAt > now) continue
    const sourceSlot = resolveSourceSlot(cast)
    if (sourceSlot === null) {
      return unavailableSourceCastWindows('replay.casts[' + index + '] ' + moveId + ' 的 agentId/sourceSlot 不能唯一定位当前 CharacterConfig；attacker 与 skill 前缀不补身份')
    }
    const key = sourceSlot + ':' + moveId
    const previous = latest.get(key)
    if (!previous || lastCastAt > previous.lastCastAt) latest.set(key, { kind: 'cast', sourceSlot, moveId, lastCastAt, currentCombatTime: now })
  }
  const sourceCastWindows = [...latest.values()].sort((a, b) => a.sourceSlot - b.sourceSlot || a.moveId.localeCompare(b.moveId))
  return { sourceCastWindows, sourceCastWindowStatus: 'complete', sourceCastWindowGap: null }
}

/** 第七参数沿用稳定通道；单类 unavailable 用显式标记，绝不改写另一类完整快照。 */
function combineRunReplaySourcePanelWindows(
  team: readonly ReplayCharacterConfig[],
  hits: ReplaySourceHitWindowEvidence,
  casts: ReplaySourceCastWindowEvidence,
): readonly SourceHitWindow[] | undefined {
  if (hits.sourceHitWindowStatus === 'unavailable' && casts.sourceCastWindowStatus === 'unavailable') return undefined
  const slots = team.filter(row => String(row.agentId).length > 0).map(row => row.slot)
  const windows: SourceHitWindow[] = []
  if (hits.sourceHitWindowStatus === 'unavailable') {
    for (const sourceSlot of slots) windows.push({ kind: 'hit-unavailable', sourceSlot })
  } else windows.push(...(hits.sourceHitWindows ?? []))
  if (casts.sourceCastWindowStatus === 'unavailable') {
    for (const sourceSlot of slots) windows.push({ kind: 'cast-unavailable', sourceSlot })
  } else windows.push(...(casts.sourceCastWindows ?? []))
  return windows
}
function summarizeObservedOwners(replay?: CalculatorReplayPackage): Pick<RunReplayAdapterResult, 'observedOwnerRows' | 'observedOwnerSummary'> {
  const summary = replay?.summary
  const byOwner = summary?.byOwner
  if (!summary || !isRecord(byOwner)) {
    return {
      observedOwnerRows: [],
      observedOwnerSummary: {
        status: 'unavailable',
        totalDamage: typeof summary?.totalDamage === 'number' ? summary.totalDamage : null,
        hits: null,
        damage: null,
      },
    }
  }
  const observedOwnerRows: ReplayObservedOwnerRow[] = Object.entries(byOwner).map(([owner, row]) => ({
    owner,
    hits: isRecord(row) && typeof row.hits === 'number' ? row.hits : null,
    damage: isRecord(row) && typeof row.damage === 'number' ? row.damage : null,
  }))
  const sum = (field: 'hits' | 'damage'): number | null => {
    let total = 0
    for (const row of observedOwnerRows) {
      const value = row[field]
      if (value === null) return null
      total += value
    }
    return total
  }
  return {
    observedOwnerRows,
    observedOwnerSummary: {
      status: 'observed',
      totalDamage: typeof summary.totalDamage === 'number' ? summary.totalDamage : null,
      hits: sum('hits'),
      damage: sum('damage'),
    },
  }
}

export class RunReplayModeledRejectionError extends Error {
  readonly issues: ReplayProvenanceDiagnostic[]

  constructor(issues: ReplayProvenanceDiagnostic[]) {
    super(issues.map(issue => `${issue.path} 是${issue.label}，命中 nullPolicy.rejectOnModeled（affectedRows=${issue.affectedRows ?? 'unknown'}）`).join('；'))
    this.name = 'RunReplayModeledRejectionError'
    this.issues = issues
  }
}

const SOURCE_LABEL: Record<ReplayProvenanceSource, ReplayProvenanceDiagnostic['label']> = {
  observed: '实测值',
  derived: '反解值',
  modeled: '假设值',
  external: '外注值',
  unknown: '未知',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isProvenance(value: unknown): value is ReplayProvenanceValue<unknown> {
  return isRecord(value) && 'value' in value && 'source' in value
    && (value.source === 'observed' || value.source === 'derived' || value.source === 'modeled'
      || value.source === 'external' || value.source === 'unknown')
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function canonicalPath(path: string): string {
  return path.replace(/^enemy\./, '').replace(/^EnemyConfig\./, '')
}

function diagnostic(path: string, source: ReplayProvenanceSource, extra?: { affectedRows?: number | null; assumption?: string | null }): ReplayProvenanceDiagnostic {
  return {
    path: canonicalPath(path),
    source,
    label: SOURCE_LABEL[source],
    affectedRows: extra?.affectedRows ?? null,
    assumption: extra?.assumption ?? null,
  }
}

function gapDetails(replay: CalculatorReplayPackage | undefined, path: string): { affectedRows?: number | null; assumption?: string | null } {
  const gap = replay?.openGaps?.find(row => {
    const field = String(row.field ?? row.path ?? '')
    const message = String(row.message ?? '')
    return field === canonicalPath(path) || field === `enemy.${canonicalPath(path)}`
      || message.includes(`enemy.${canonicalPath(path)}`)
  })
  return gap ? {
    affectedRows: typeof gap.affectedRows === 'number' ? gap.affectedRows : null,
    assumption: typeof (gap.assumption ?? gap.message) === 'string' ? String(gap.assumption ?? gap.message) : null,
  } : {}
}

function unwrap(value: unknown, path: string, replay: CalculatorReplayPackage | undefined, out: ReplayProvenanceDiagnostic[]): unknown {
  if (Array.isArray(value)) return value.map((row, index) => unwrap(row, `${path}[${index}]`, replay, out))
  if (isProvenance(value)) {
    out.push(diagnostic(path, value.source, {
      affectedRows: value.affectedRows,
      assumption: value.assumption,
    }))
    return unwrap(value.value, path, replay, out)
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unwrap(child, path ? `${path}.${key}` : key, replay, out)]))
  }
  return value
}

function collectMetaProvenance(replay: CalculatorReplayPackage | undefined, out: ReplayProvenanceDiagnostic[]): void {
  for (const source of ['derived', 'modeled'] as const) {
    for (const path of replay?.meta?.provenance?.[source] ?? []) {
      if (out.some(row => row.path === canonicalPath(path))) continue
      out.push(diagnostic(path, source, gapDetails(replay, path)))
    }
  }
}

/** 标定窗口按属性汇总：31300 4pc 的 segments 逐段带 element，**不是**全属性并集。 */
export interface ReplayAnomalySegmentCoverage {
  /** 修饰器里出现过的属性 → 窗口秒数与占战斗时长的比例 */
  perElement: Record<string, { seconds: number; valuePct: number; share: number | null }>
  /** 所有段落的并集比例（= anomaly.coverage.ratio）；只能当索引，不能当某属性自己的覆盖率 */
  unionRatio: number | null
  battleSeconds: number | null
}

/**
 * 把 `enemy.anomaly.resistanceModifiers[].segments[]` 折成「逐属性覆盖率」。
 *
 * 2026-11-27 的口径：`anomaly.coverage.ratio`（B22 0.796956）是**全属性并集**，它只说明
 * 「这个 modifier 挂着」，不说明任一属性自己的覆盖率。31300 4pc 的段落全部是
 * `element: "Fire", valuePct: -20` ⇒ Fire 79.70%、其余属性 0；把它当 Wind 的减抗击穿
 * 会直接串元素（见 docs/COMBAT_RECONCILE.md 与 buildup-audit 的逐击配对）。
 *
 * 本函数只做**标定证据**汇总，返回值不进引擎（引擎侧的输入仍是 `anomalyBase` 与
 * `discEffectCoverages` 滑块，见下方 @fact）。
 */
export function summarizeAnomalySegmentCoverage(config: {
  resistanceModifiers?: unknown
  anomalyCoverage?: unknown
}): ReplayAnomalySegmentCoverage {
  const coverage = isRecord(config.anomalyCoverage) ? config.anomalyCoverage : null
  const battleSeconds = numberOrNull(coverage?.battleSeconds)
  const unionRatio = numberOrNull(coverage?.ratio)
  const perElement: ReplayAnomalySegmentCoverage['perElement'] = {}
  const modifiers = Array.isArray(config.resistanceModifiers) ? config.resistanceModifiers : []
  for (const modifier of modifiers) {
    if (!isRecord(modifier) || !Array.isArray(modifier.segments)) continue
    for (const segment of modifier.segments) {
      if (!isRecord(segment)) continue
      const element = String(segment.element ?? '') || 'unknown'
      const to = numberOrNull(segment.to_s)
      const from = numberOrNull(segment.from_s)
      const seconds = numberOrNull(segment.durationS) ?? (to !== null && from !== null ? to - from : 0)
      const valuePct = numberOrNull(segment.valuePct) ?? 0
      const entry = perElement[element] ?? { seconds: 0, valuePct, share: null }
      entry.seconds += Math.max(0, seconds)
      entry.valuePct = valuePct
      entry.share = battleSeconds && battleSeconds > 0 ? entry.seconds / battleSeconds : null
      perElement[element] = entry
    }
  }
  return { perElement, unionRatio, battleSeconds }
}

function describeSegmentCoverage(summary: ReplayAnomalySegmentCoverage): string | null {
  const entries = Object.entries(summary.perElement)
  if (!entries.length) return null
  const parts = entries.map(([element, row]) =>
    `${element} ${row.valuePct > 0 ? '+' : ''}${row.valuePct}pp ${row.seconds.toFixed(1)}s`
    + (row.share === null ? '' : ` = ${(row.share * 100).toFixed(2)}%`))
  const union = summary.unionRatio === null ? '（无 ratio）' : `coverage.ratio=${summary.unionRatio.toFixed(6)}`
  return `标定窗口按属性：${parts.join('；')}；${union} 是全属性并集，其它属性覆盖 = 0，不得套用`
}

function normalizeCoverageMap(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {}
  const out: Record<string, number> = {}
  for (const [effectId, raw] of Object.entries(value)) {
    const number = numberOrNull(raw)
    if (number !== null) out[effectId] = Math.max(0, Math.min(100, number))
  }
  return out
}

// @fact engine:replay/enemy-anomaly 口径: base 是唯一计算器输入（external 带 source；unavailable=未知，不许当 0），resistanceModifiers/coverage 只做标定证据（use=calibration-evidence），31300 的实测覆盖率只走 discEffectCoverages 滑块 | 据 用户@2026-11-27 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#consumeAnomalyBlocks | 信 确认
// ⟳复核: 2026-11 enemy 三块/覆盖率消费规则变更时重跑 runReplayAdapter.test.ts | 到期 2027-02-28
/**
 * 消费 `enemy.resistances.anomaly.base`，并显式丢弃两个标定证据块。
 *
 * 2026-11-27 的三块消费规则不同：
 *  - base.external：唯一可进计算器的异常抗性，value 是 fraction，source 必须非空；
 *  - base.unavailable：未知，保留 null / 不写表，**不得**当 0；
 *  - anomaly.resistanceModifiers / anomaly.coverage：只做标定证据，绝不作为输入，避免与
 *    已建模的 31300 4pc（enemy{attribute}AnomalyResReduction + 覆盖率滑块）双计。
 */
/** 标定证据的统一措辞：先按属性拆开，再点明 ratio 是全属性并集，不能套到别的属性上。 */
function calibrationGap(config: ReplayEnemyInput): string {
  const detail = describeSegmentCoverage(summarizeAnomalySegmentCoverage(config))
  return `enemy.anomaly.resistanceModifiers/coverage 是标定证据，不是计算器输入；已忽略${detail ? `（${detail}）` : ''}`
}

function consumeAnomalyBlocks(
  enemy: ReplayEnemyConfig,
  config: ReplayEnemyInput,
  provenance: ReplayProvenanceDiagnostic[],
  inputGaps: string[],
): void {
  const target = enemy as unknown as Record<string, unknown>
  const base = isRecord(config.anomalyBase) ? config.anomalyBase : null
  const hasCalibration = config.resistanceModifiers !== undefined || config.anomalyCoverage !== undefined
  delete target.anomalyBase
  delete target.resistanceModifiers
  delete target.anomalyCoverage
  if (!base) {
    if (hasCalibration) inputGaps.push(calibrationGap(config))
    return
  }
  const state = base.state
  if (state === 'external') {
    const value = numberOrNull(base.value)
    if (value === null || !base.source) {
      target.anomalyResistances = null
      inputGaps.push('enemy.anomaly.base external 缺 value 或 source：未知，不用 0 代替')
    } else {
      const pct = value * 100
      target.anomalyResistances = Object.fromEntries(
        STANDARD_ENEMY_DEBUFF_ELEMENTS.map(element => [element, pct]),
      )
      provenance.push(diagnostic('anomalyBase', 'external', { assumption: `source: ${base.source}` }))
    }
  } else if (state === 'unavailable') {
    target.anomalyResistances = null
    inputGaps.push('enemy.anomaly.base unavailable：未知，adapter 保留 null；若引擎以 0 继续计算，那是显式模型假设，不是日志值')
  } else {
    target.anomalyResistances = null
    inputGaps.push(`enemy.anomaly.base state=${String(state ?? '(missing)')}：未知，不用 0 代替`)
  }
  if (hasCalibration) inputGaps.push(calibrationGap(config))
}

/**
 * 唯一映射入口。config 提供 calculator 形状与 nullPolicy；replay 仅补充 provenance 和 per-row 证据。
 * 任何 rejectOnModeled 命中都会整体拒绝，不提供“换成默认值继续”的旁路。
 */
/** 只注入实测 Chain 逐次证据；不消费敌人/面板等 modeled 字段，也不绕过完整适配的拒绝门。 */
export function applyRunReplayChainEvidence(
  replay: CalculatorReplayPackage | undefined,
  team: Array<{
    agentId: string
    chainEventStates?: readonly string[]
    chainCountTotalOverride?: number
  }>,
): void {
  const actions = replay?.axis?.actionInstances ?? []
  for (const member of team) {
    const states = getAgentMechanic(member.agentId)?.chainAttackStatesFromReplay?.(actions)
    if (states?.length) {
      member.chainEventStates = [...states]
      // 实测复刻的总次数与逐次状态是同一证据；不能让预测失衡/赠链供给截掉已发生的 Chain。
      member.chainCountTotalOverride = states.length
    }
  }
}

type BanyueRawCast = { start: number; end: number; inStun: boolean }

const BANYUE_REPLAY_MOVES = {
  lunDao: '1471015', shiZiHouNu: '1471016', diDong: '1471013', shanYaoNu: '1471017',
} as const
const BANYUE_FREE_COMBO_MOVES = new Set([BANYUE_REPLAY_MOVES.lunDao, BANYUE_REPLAY_MOVES.shiZiHouNu])
const BANYUE_QINGSHAN_MOVE = '1471009'
const BANYUE_EX_COST = { lunDao: 20, shiZiHouNu: 40, diDong: 20, shanYaoNu: 40 } as const
const BANYUE_CAST_EPS = 1e-7

/**
 * @fact engine:replay/般岳实战ledger 口径: 只用1471主目标正伤害raw hit_split累计到1的施放组；每次1471009倾山前最后两组论道/狮子吼·怒是怒相免费组，其余按during_stun拆axisEx/outEx；flashIncome直接采用ledger.byMember.Banyue.Adrenaline.income.total闭合总收入；resourceEvents中小于1的per-frame tick不按阈值扣减，不把付费actionInstances数量或小数hit_split当次数 | 据 B35原始日志与banyueB35AxisPreset免费连段口径@2026-12-06 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#deriveBanyueReplayLedger | 信 高
 */
export function deriveBanyueReplayLedger(replay?: CalculatorReplayPackage): BanyueObservedReplay | undefined {
  if (!replay?.hits || !replay.axis?.resources || !Array.isArray(replay.axis.resourceEvents) || !replay.ledger?.byMember) return undefined
  const hits = replay.hits
  const castsByMove = new Map<string, BanyueRawCast[]>()
  const moveOf = (hit: (typeof hits)[number]) => String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '')
  const wanted = new Set([...Object.values(BANYUE_REPLAY_MOVES), BANYUE_QINGSHAN_MOVE])
  for (const moveId of wanted) {
    const rows = hits.filter(hit => String(hit.damage_owner_id ?? '') === '1471'
      && moveOf(hit) === moveId
      && (hit.target === undefined || hit.target === 'enemy (main)')
      && Number(hit.damage ?? 1) > 0)
      .map((hit, index) => ({ hit, index }))
      .sort((a, b) => (Number(a.hit.seq ?? a.hit.time_s ?? a.index) - Number(b.hit.seq ?? b.hit.time_s ?? b.index)) || a.index - b.index)
    const casts: BanyueRawCast[] = []
    let start = 0, end = 0, split = 0, inStun = false, hasRow = false
    const flush = () => {
      if (!hasRow) return
      // hit_split 的浮点尾差不是一个额外施放；完整施放边界遵循 preset 的累计 1 口径。
      if (split > BANYUE_CAST_EPS) casts.push({ start, end, inStun })
      start = 0; end = 0; split = 0; inStun = false; hasRow = false
    }
    for (const { hit } of rows) {
      if (hasRow && split >= 1 - BANYUE_CAST_EPS) flush()
      const time = Number(hit.time_s ?? 0)
      if (!hasRow) start = time
      end = time
      split += Math.max(0, Number(hit.hit_split ?? 1))
      inStun ||= hit.during_stun === 'Yes'
      hasRow = true
    }
    flush()
    castsByMove.set(moveId, casts)
  }
  const free = new Set<BanyueRawCast>()
  const qingShan = castsByMove.get(BANYUE_QINGSHAN_MOVE) ?? []
  for (const moveId of BANYUE_FREE_COMBO_MOVES) {
    const casts = castsByMove.get(moveId) ?? []
    for (const qing of qingShan) {
      const candidates = casts.filter(cast => !free.has(cast) && cast.start < qing.start - BANYUE_CAST_EPS)
      for (const cast of candidates.slice(-2)) free.add(cast)
    }
  }
  const axisEx = { lunDao: 0, shiZiHouNu: 0, diDong: 0, shanYaoNu: 0 }
  const outEx = { lunDao: 0, shiZiHouNu: 0, diDong: 0, shanYaoNu: 0 }
  for (const key of Object.keys(BANYUE_REPLAY_MOVES) as Array<keyof typeof BANYUE_REPLAY_MOVES>) {
    for (const cast of castsByMove.get(BANYUE_REPLAY_MOVES[key]) ?? []) {
      if (free.has(cast)) continue
      if (cast.inStun) axisEx[key]++
      else outEx[key]++
    }
  }
  // 没有 raw 施放证据时不把资源快照伪造成一套零招式 ledger。
  if (Object.values(axisEx).every(v => v === 0) && Object.values(outEx).every(v => v === 0)) return undefined
  const banyueResources = replay.axis.resources.Banyue
  const adrenaline = banyueResources?.Adrenaline
  const fury = banyueResources?.CurAngerValue
  const ledgerAdrenaline = replay.ledger.byMember.Banyue?.Adrenaline
  const totalIncome = ledgerAdrenaline?.income?.total
  const totalSpend = adrenaline?.spend ?? ledgerAdrenaline?.spend
  const furyIncome = fury?.income
  if (![totalIncome, totalSpend, furyIncome].every(value => Number.isFinite(value))) return undefined
  const outSpend = (Object.keys(outEx) as Array<keyof typeof outEx>).reduce((sum, key) => sum + outEx[key] * BANYUE_EX_COST[key], 0)
  return {
    flashIncome: Number(totalIncome),
    furyIncome: Number(furyIncome),
    totalSpend: Number(totalSpend),
    axisSpend: Math.max(0, Number(totalSpend) - outSpend),
    axisEx,
    outEx,
  }
}

function deriveJufufuObservedTigerRoarTiming(replay: CalculatorReplayPackage): JufufuObservedTigerRoarTiming | undefined {
  if (!replay.hits || !replay.buffSpans) return undefined
  const moveIdOf = (hit: ReplayHitRecord): string | undefined => {
    const moveId = hit.moveId ?? hit.skill_id
    return moveId == null ? undefined : String(moveId)
  }
  const tagsOf = (hit: ReplayHitRecord): string[] => (hit.attack_tags ?? '').split('|').filter(Boolean)
  const hits = replay.hits.filter(hit => String(hit.damage_owner_id ?? '') === '1391')
  const exHits = hits.filter(hit => moveIdOf(hit) === '1391007').sort((a, b) => Number(a.time_s) - Number(b.time_s) || Number(a.seq) - Number(b.seq))
  const chainHits = hits.filter(hit => moveIdOf(hit) === '1391013' || (!hit.moveId && hit.skill_id == null && tagsOf(hit).includes('ChainAttack')))
    .sort((a, b) => Number(a.time_s) - Number(b.time_s) || Number(a.seq) - Number(b.seq))
  const firstChain = chainHits[0]
  const validContact = (hit: ReplayHitRecord | undefined): boolean => !!hit
    && Number.isInteger(hit.seq) && Number.isFinite(hit.time_s)
    && Number.isFinite(hit.hit_split) && Number(hit.hit_split) > 0
  if (!exHits.length || !validContact(firstChain) || exHits.some(hit => !validContact(hit) || !['Yes', 'No'].includes(hit.during_stun ?? ''))) return undefined
  const activationSeconds = replay.buffSpans
    .filter(span => span.holder === 'Ju Fufu' && (span.buff ?? '').startsWith('Jufufu_PotEffectModifier'))
    .map(span => span.start_s)
    .filter((value): value is number => Number.isFinite(value))
    .sort((a, b) => a - b)[0]
  if (activationSeconds === undefined || activationSeconds < 0) return undefined
  const tigerRoarActivationMs = activationSeconds * 1000
  const firstChainMs = Number(firstChain!.time_s) * 1000
  if (tigerRoarActivationMs > firstChainMs) return undefined
  // 窗外前置段才有“只扣有效失衡、不动窗内”的完整证据；窗内/unknown不降级猜算。
  const preHits = exHits.filter(hit => Number(hit.time_s) * 1000 < tigerRoarActivationMs)
  if (!preHits.length || preHits.some(hit => hit.during_stun !== 'No')) return undefined
  return {
    precision: 'observedHitContacts',
    tigerRoarActivationMs,
    preTigerRoarExSpecial: {
      moveId: '1391007',
      startMs: Number(preHits[0]!.time_s) * 1000,
      endMs: Number(preHits[preHits.length - 1]!.time_s) * 1000,
      hitSplit: preHits.reduce((sum, hit) => sum + Number(hit.hit_split), 0),
      hitSeqs: preHits.map(hit => Number(hit.seq)),
    },
    firstTigerChainContact: {
      moveId: '1391013', startMs: firstChainMs, endMs: firstChainMs,
      hitSplit: Number(firstChain!.hit_split), hitSeq: Number(firstChain!.seq),
    },
  }
}

/**
 * @fact engine:replay/般岳Basic第二段实战计数 口径: 仅完整hit时钟下owner=1471、moveId=skill_id=1471002、AttackNormal|Normal、主目标正伤害的完整候选行按hit_split汇总总rowCalls与during_stun=Yes；任一候选身份/时钟不完整保持undefined，只补observedMoveCounts/InStun缺键，不覆盖EX/chain/ultimate | 据 B35原始日志与1471002只读根因@2026-12-06 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#deriveBanyueBasicSecondObservedCounts | 信 高
 */
function deriveBanyueBasicSecondObservedCounts(replay?: CalculatorReplayPackage): { total: number; inStun: number } | undefined {
  const hits = replay?.hits
  if (!hits || !Number.isFinite(replay?.meta?.durationSeconds)
    || !hits.every(hit => Number.isInteger(hit.seq) && Number.isFinite(hit.time_s))) return undefined
  const rows = hits.filter(hit => String(hit.moveId ?? '') === '1471002' || String(hit.skill_id ?? '') === '1471002')
  if (rows.length === 0) return undefined
  const complete = rows.every(hit => String(hit.damage_owner_id ?? '') === '1471'
    && String(hit.moveId ?? '') === '1471002' && String(hit.skill_id ?? '') === '1471002'
    && String(hit.attack_tags ?? '').split('|').includes('AttackNormal')
    && String(hit.attack_tags ?? '').split('|').includes('Normal')
    && hit.target === 'enemy (main)' && Number.isFinite(hit.damage) && Number(hit.damage) > 0
    && Number.isFinite(hit.hit_split) && Number(hit.hit_split) > 0
    && (hit.during_stun === 'Yes' || hit.during_stun === 'No'))
  if (!complete) return undefined
  return rows.reduce((total, hit) => {
    total.total += Number(hit.hit_split)
    if (hit.during_stun === 'Yes') total.inStun += Number(hit.hit_split)
    return total
  }, { total: 0, inStun: 0 })
}

function observedRowsAtPath<T extends object>(replay: CalculatorReplayPackage | undefined, path: string): { provided: boolean; rows: T[] } {
  const prefix = 'enemy.observed.'
  const key = path.startsWith(prefix) ? path.slice(prefix.length) : ''
  const value = key && !key.includes('.') ? replay?.enemy?.observed?.[key] : undefined
  return {
    provided: Array.isArray(value),
    rows: Array.isArray(value) ? (value as T[]).map(row => ({ ...row })) : [],
  }
}

// @fact engine:replay/enemy-diagnostics 口径: kind/initialHp/finalHp/resistancePerRow只作诊断，不作EnemyConfig计算输入；defReduction按声明perRowPath读取且不塌缩 | 据 calculator-replay/1适配器契约复核@2026-12-09 | 验 src/composables/__tests__/runReplayAdapter.test.ts | 锚 src/composables/runReplayAdapter.ts#adaptRunReplay | 信 高
export function adaptRunReplay(config: CalculatorConfigPackage, replay?: CalculatorReplayPackage, currentCombatTime?: number): RunReplayAdapterResult {
  if (config.format && config.format !== 'calculator-config/1') throw new Error(`不支持的 calculator config 格式：${config.format}`)
  if (config.replayFormat && config.replayFormat !== 'calculator-replay/1') throw new Error(`不支持的 replay 格式：${config.replayFormat}`)
  if (replay?.format && replay.format !== 'calculator-replay/1') throw new Error(`不支持的 replay 格式：${replay.format}`)

  const provenance: ReplayProvenanceDiagnostic[] = []
  const enemy = unwrap(config.EnemyConfig, 'enemy', replay, provenance) as ReplayEnemyConfig & {
    kind?: string | null
    initialHp?: number | null
    finalHp?: number | null
  }
  const enemyDiagnostics: ReplayEnemyDiagnostics = {
    kind: enemy.kind ?? null,
    initialHp: enemy.initialHp ?? null,
    finalHp: enemy.finalHp ?? null,
    resistancePerRow: [],
  }
  const globalBuffs = config.GlobalBuffRow.map(row => unwrap(row, 'globalBuffs', replay, provenance) as Partial<GlobalBuffRow>)
  const team = config.CharacterConfig.map(row => {
    const adapted = unwrap(row, `team[${row.slot}]`, replay, provenance) as ReplayCharacterConfig
    return {
      ...adapted,
      skillLevels: adapted.skillLevels ? [...adapted.skillLevels] : undefined,
      skillLevelsByType: adapted.skillLevelsByType ? { ...adapted.skillLevelsByType } : undefined,
    }
  })
  collectMetaProvenance(replay, provenance)
  const banyueReplay = deriveBanyueReplayLedger(replay)
  if (banyueReplay) {
    for (const member of team) if (member.agentId === '1471') member.banyueReplay = banyueReplay
  }

  const fullTriggerHitClock = !!replay && Array.isArray(replay.hits)
    && Number.isFinite(replay.meta?.durationSeconds)
    && replay.hits.every(hit => Number.isInteger((hit as unknown as { seq?: unknown }).seq) && Number.isFinite(hit.time_s))
  const observedTriggers = fullTriggerHitClock
    ? buildObservedReplayTriggers(replay as unknown as ReplayTriggerSource)
    : undefined
  if (observedTriggers) {
    for (const member of team) {
      if (member.agentId === '1451') {
        const counts = Object.fromEntries([...LUCIA_ADDITIONAL_ATTACK_MOVE_IDS].map(moveId => [moveId, 0]))
        for (const execution of observedTriggers.luciaExecutions) {
          if (execution.kind === 'additionalAttack' && execution.moveId) counts[execution.moveId] = (counts[execution.moveId] ?? 0) + 1
        }
        member.observedMoveCounts = { ...member.observedMoveCounts, ...counts }
      } else if (member.agentId === '1391') {
        const spinCount = observedTriggers.stream.events.filter(event => event.kind === 'jufufuSpinHit').length
        const tigerChainHits = replay!.hits!.filter(hit => {
          if (String(hit.damage_owner_id ?? '') !== '1391') return false
          const moveId = String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '')
          return moveId === '1391013' || (!moveId && String(hit.attack_tags ?? '').split('|').includes('ChainAttack'))
        })
        const tigerChainCount = tigerChainHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const tigerChainInStun = tigerChainHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const basicFirstHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391001')
        const basicFirstCount = basicFirstHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const basicFirstInStun = basicFirstHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const basicSecondHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391002')
        const basicSecondCount = basicSecondHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const basicSecondInStun = basicSecondHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const basicThirdHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391003')
        const basicThirdCount = basicThirdHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const basicThirdInStun = basicThirdHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const basicFourthHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391004')
        const basicFourthCount = basicFourthHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const basicFourthInStun = basicFourthHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const basicHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391005')
        const basicCount = basicHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const basicInStun = basicHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const exHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391007')
        const exCount = exHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const exInStun = exHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const dashHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391008')
        const dashCount = dashHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const dashInStun = dashHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const dodgeHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391011')
        const dodgeCount = dodgeHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const dodgeInStun = dodgeHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const specialHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391006')
        const specialCount = specialHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const specialInStun = specialHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const manualChainHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391012')
        const manualChainCount = manualChainHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const manualChainInStun = manualChainHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        const rushHits = replay!.hits!.filter(hit => String(hit.damage_owner_id ?? '') === '1391'
          && String(hit.moveId ?? hit.calculatorMoveId ?? hit.skill_id ?? '') === '1391022')
        const rushCount = rushHits.reduce((sum, hit) => sum + (hit.hit_split ?? 1), 0)
        const rushInStun = rushHits.reduce((sum, hit) => sum + (hit.during_stun === 'Yes' ? (hit.hit_split ?? 1) : 0), 0)
        member.observedMoveCounts = { ...member.observedMoveCounts, '1391001': basicFirstCount, '1391002': basicSecondCount, '1391003': basicThirdCount, '1391004': basicFourthCount, '1391005': basicCount, '1391006': specialCount, '1391007': exCount, '1391008': dashCount, '1391010': spinCount, '1391011': dodgeCount, '1391012': manualChainCount, '1391013': tigerChainCount, '1391022': rushCount }
        member.observedMoveInStunCounts = { ...member.observedMoveInStunCounts, '1391001': basicFirstInStun, '1391002': basicSecondInStun, '1391003': basicThirdInStun, '1391004': basicFourthInStun, '1391005': basicInStun, '1391006': specialInStun, '1391007': exInStun, '1391008': dashInStun, '1391011': dodgeInStun, '1391012': manualChainInStun, '1391013': tigerChainInStun, '1391022': rushInStun }
      } else if (member.agentId === '1471') {
        const basicSecond = deriveBanyueBasicSecondObservedCounts(replay)
        if (basicSecond) {
          if (member.observedMoveCounts?.['1471002'] === undefined) {
            member.observedMoveCounts = { ...member.observedMoveCounts, '1471002': basicSecond.total }
          }
          if (member.observedMoveInStunCounts?.['1471002'] === undefined) {
            member.observedMoveInStunCounts = { ...member.observedMoveInStunCounts, '1471002': basicSecond.inStun }
          }
        }
      }
    }
  }
  for (const member of team) {
    if (member.agentId !== '1391') continue
    const timing = observedTriggers ? deriveJufufuObservedTigerRoarTiming(replay!) : undefined
    if (timing) member.jufufuObservedTigerRoarTiming = timing
    else delete member.jufufuObservedTigerRoarTiming
  }

  const rejectPaths = new Set((config.nullPolicy?.rejectOnModeled ?? []).map(canonicalPath))
  const rejected = provenance.filter(row => row.source === 'modeled' && rejectPaths.has(row.path))
  const covered = new Set(provenance.map(row => row.path))
  // config-only 入口没有 value/source 包装；rejectOnModeled 本身就是该字段为 modeled 的契约证据。
  for (const path of rejectPaths) {
    if (covered.has(path)) continue
    const value = enemy[path as keyof ReplayEnemyConfig]
    if (value === null || value === undefined) continue
    rejected.push(diagnostic(path, 'modeled', gapDetails(replay, path)))
  }
  if (rejected.length) throw new RunReplayModeledRejectionError(rejected)

  const inputGaps: string[] = []
  if (replay?.hits && !fullTriggerHitClock) inputGaps.push('全场hit/cast时钟未构建：hits缺seq/time_s或meta.durationSeconds；保留未知，不按局部行补齐')
  consumeAnomalyBlocks(enemy, config.EnemyConfig, provenance, inputGaps)
  const discEffectCoverages = normalizeCoverageMap(config.discEffectCoverages)
  for (const row of team) {
    if (row.skillLevels && !row.skillLevelsByType) {
      inputGaps.push('skillLevels 数组未消费：缺少 skillLevelsByType，无法按 moveId 对应技能类型；已保留快照')
    }
    if (row.skillLevelsByType?.core !== undefined) {
      inputGaps.push(`skillLevelsByType.core[${row.agentId}#slot${row.slot}] 仅保留快照：本次执行行通道不消费 core 被动等级`)
    }
  }
  if (!replay) inputGaps.push('未提供 calculator-replay.json：config 中无包装标量只能按 nullPolicy 判定，无法补齐 derived affectedRows')
  const actionAssociations = summarizeReplayActionAssociations(replay)
  const observedOwners = summarizeObservedOwners(replay)
  const sourceHitWindowEvidence = deriveRunReplaySourceHitWindows(team, replay, currentCombatTime)
  const sourceCastWindowEvidence = deriveRunReplaySourceCastWindows(team, replay, currentCombatTime)
  const sourcePanelWindows = combineRunReplaySourcePanelWindows(team, sourceHitWindowEvidence, sourceCastWindowEvidence)
  if (actionAssociations.total > 0
    && (actionAssociations.castMoveIdPresent < actionAssociations.total || actionAssociations.fullActionBounds < actionAssociations.total)) {
    inputGaps.push(`actionInstances 仅作关联诊断：castMoveId=${actionAssociations.castMoveIdPresent}/${actionAssociations.total}，fullActionBounds=${actionAssociations.fullActionBounds}/${actionAssociations.total}；未接入逐实例执行轴`)
  }
  const defReductionObservation = observedRowsAtPath<ReplayDefReductionRow>(
    replay,
    enemy.defReduction?.perRowPath ?? 'enemy.observed.defReductionPerRow',
  )
  enemyDiagnostics.resistancePerRow = observedRowsAtPath<ReplayResistanceRow>(replay, 'enemy.observed.resistancePerRow').rows
  if (enemy.defReduction?.deliverAs === 'perRow' && !defReductionObservation.provided) {
    inputGaps.push(`${enemy.defReduction.perRowPath ?? 'enemy.observed.defReductionPerRow'}：未提供 perRow 数据，未塌缩成常数`)
  }

  // 逐 Chain 状态只消费原始 actionInstances 顺序，不从聚合 actionCounts / 总伤反推。
  applyRunReplayChainEvidence(replay, team)

  const slotByAgent = new Map<string, number>()
  for (const member of team) {
    if (slotByAgent.has(member.agentId)) throw new Error(`CharacterConfig agentId=${member.agentId} 重复；交互输入无法定位槽位`)
    slotByAgent.set(member.agentId, member.slot)
  }
  const resolveOperationalSlot = (input: { agentId: string; slot?: number }, kind: string): number => {
    const slot = slotByAgent.get(input.agentId)
    if (slot === undefined) throw new Error(`${kind} agentId=${input.agentId} 不在 CharacterConfig`)
    if (input.slot !== undefined && input.slot !== slot) {
      throw new Error(`${kind} agentId=${input.agentId} 的 teamOrder slot=${input.slot} 与 CharacterConfig slot=${slot} 冲突`)
    }
    return slot
  }
  const assertOperationalSource = (source: unknown, kind: string): ReplayOperationalSource => {
    if (source !== 'observed' && source !== 'derived') throw new Error(`${kind}.source 只允许 observed/derived`)
    return source
  }
  const interactionInputs: AppliedReplayInteractionInput[] = (config.interactionInputs ?? []).map(input => {
    const kind = `interactionInputs[${input.agentId}]`
    const slot = resolveOperationalSlot(input, 'interactionInputs')
    const source = assertOperationalSource(input.source, kind)
    const result: AppliedReplayInteractionInput = { ...input, slot, source }
    for (const field of ['parryCount', 'parryNoFollowUpCount', 'dodgeCounterCount'] as const) {
      const value = input[field]
      if (value === undefined) continue
      if (!Number.isInteger(value) || value < 0) throw new Error(`${kind}.${field} 必须是非负整数`)
      provenance.push(diagnostic(`team[${slot}].${field}`, source, { assumption: 'combat-log casts/switchIns 实测事件' }))
    }
    return result
  })
  const comboAlignOverrides: AppliedReplayComboAlignOverride[] = (config.comboAlignOverrides ?? []).map(input => {
    const kind = `comboAlignOverrides[${input.agentId}:${input.moveId}]`
    const slot = resolveOperationalSlot(input, 'comboAlignOverrides')
    const source = assertOperationalSource(input.source, kind)
    if (!input.moveId || !Number.isFinite(input.ratio) || input.ratio < 0 || input.ratio > 1) {
      throw new Error(`${kind} 要求非空 moveId 且 ratio ∈ [0,1]`)
    }
    provenance.push(diagnostic(`team[${slot}].comboAlign.${input.moveId}`, source, { assumption: input.basis ?? '逐招实测覆盖' }))
    return { ...input, slot, source }
  })
  const interactionOverrides: InteractionCountOverride[] = interactionInputs.flatMap(input =>
    (['parryCount', 'parryNoFollowUpCount', 'dodgeCounterCount'] as const).flatMap(field =>
      input[field] === undefined ? [] : [{ slot: input.slot, field, value: input[field] }],
    ),
  )
  return {
    enemy,
    globalBuffs,
    team,
    discEffectCoverages,
    defReductionPerRow: defReductionObservation.rows,
    interactionInputs,
    interactionOverrides,
    comboAlignOverrides,
    actionAssociations,
    ...observedOwners,
    enemyDiagnostics,
    ...sourceHitWindowEvidence,
    ...sourceCastWindowEvidence,
    sourcePanelWindows,
    observedTriggers,
    provenance,
    inputGaps,
  }
}

/**
 * null 进入引擎前必须显式拒绝；否则 store 的默认值会污染 replay 的“未知”。
 * 唯一例外：`anomalyResistances` 整表 null = base unavailable，保留为未知并交给 inputGaps；
 * 不在这里把它变成 0（那正是 2026-11-27 口径禁止的静默补齐）。
 */
const REPLAY_ENEMY_DIAGNOSTIC_KEYS = new Set(['kind', 'initialHp', 'finalHp'])

export function assertRunReplayCalculatorReady(result: RunReplayAdapterResult): void {
  const missing: string[] = []
  for (const [key, value] of Object.entries(result.enemy)) {
    // anomalyResistances 整表 null = base unavailable（未知），不是可补的默认值；由 inputGaps 记录。
    if (!REPLAY_ENEMY_DIAGNOSTIC_KEYS.has(key) && key !== 'defReduction' && key !== 'anomalyResistances' && value === null) missing.push(`enemy.${key}`)
  }
  for (const table of ['damageResistances', 'stunResistances', 'anomalyResistances'] as const) {
    const resistance = result.enemy[table]
    if (!resistance) continue
    for (const [key, value] of Object.entries(resistance)) if (value === null) missing.push(`enemy.${table}.${key}`)
  }
  if (missing.length) throw new Error(`replay 含未知值，禁止用计算器默认值补齐：${missing.join('、')}`)
}

/**
 * 非 replay 字段沿用 setAgent 的完整初始化；replay 明确给出的键随后逐项覆盖（包括 null）。
 * 调用前必须先过 assertRunReplayCalculatorReady，避免 EnemyConfig null 被 setEnemy 的默认行为吞掉。
 */
export function applyRunReplayToConfigStore(result: RunReplayAdapterResult, store: ConfigModel): void {
  assertRunReplayCalculatorReady(result)
  const enemyPatch = { ...result.enemy } as Record<string, unknown>
  // 整表 null = base unavailable；不把 null 写进 store（store 的默认 0 不是日志的 0，
  // 但 adapter 已经把「未知」记录在 inputGaps，不能在这里伪造一个数值）。
  if (enemyPatch.anomalyResistances == null) delete enemyPatch.anomalyResistances
  store.setEnemy(enemyPatch as unknown as Partial<EnemyConfig>)
  store.globalBuffs.splice(0, store.globalBuffs.length, ...result.globalBuffs as GlobalBuffRow[])
  for (const replayChar of result.team) {
    store.setAgent(replayChar.slot, replayChar.agentId)
    const target = store.team[replayChar.slot] as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(replayChar)) {
      if (key === 'skillLevels') continue
      target[key] = value
    }
  }
  // 交互与逐招覆盖也必须在 setAgent 之后写，避免被槽位重建吞掉。
  for (const input of result.interactionInputs) {
    const target = store.team[input.slot]
    if (!target || target.agentId !== input.agentId) throw new Error(`交互输入 slot=${input.slot} 与 agentId=${input.agentId} 不一致`)
    for (const field of ['parryCount', 'dodgeCounterCount'] as const) {
      const value = input[field]
      if (value !== undefined) target[field] = value
    }
  }
  for (const input of result.comboAlignOverrides) {
    if (store.team[input.slot]?.agentId !== input.agentId) throw new Error(`合轴输入 slot=${input.slot} 与 agentId=${input.agentId} 不一致`)
    store.setComboAlignOverride(input.slot, input.moveId, input.ratio)
  }
  // 覆盖率是「已建模机制的滑块」，不是新的抗性输入；必须在 setAgent 之后写（setAgent 会重建槽位）。
  for (const [effectId, coverage] of Object.entries(result.discEffectCoverages)) {
    store.setDiscEffectCoverage(effectId, coverage)
  }
}

export interface ReplayPanelSet {
  slot: number
  agentId: string
  outOfCombat: PanelValues
  inCombat: PanelValues
  result: PanelResult
}

/** PanelValues 只从 CharacterConfig + catalog 经 core/panel 推导，不抄 replay 的 observed 面板。 */
export function deriveRunReplayPanels(team: readonly ReplayCharacterConfig[], catalog: Catalog): ReplayPanelSet[] {
  const sets = new Map(catalog.driveDiscSets.map(set => [set.id, set]))
  return team.map(character => {
    const agent = catalog.agents.find(row => row.id === character.agentId)
    if (!agent) throw new Error(`catalog 缺少角色 ${character.agentId}`)
    const wEngine = catalog.wEngines.find(row => row.id === character.wEngineId || row.legacyIds?.includes(character.wEngineId))
    const result = calcPanel(agent, wEngine, character.driveDisc as DriveDiscConfig, sets, [], catalog.statRules, {
      cinemaLevel: character.cinemaLevel,
      wEngineModLevel: character.wEngineModLevel,
      // 不用 ??：null + false 必须原样进入 effectivePotentialLevelOf，由开关归一为 I 档。
      potentialLevel: character.potentialLevel as number,
      potentialEnabled: character.potentialEnabled,
    })
    return { slot: character.slot, agentId: character.agentId, outOfCombat: result.outOfCombat, inCombat: result.inCombat, result }
  })
}
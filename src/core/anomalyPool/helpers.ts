/**
 * 积蓄池计算引擎
 *
 * 核心机制（来源：啵啵獭「绝区零底层机制」异常学）：
 *
 * 1. 积蓄上限公式：
 *    实际上限 = 基础值(3000) × boss系数 × 危局异常系数 × 累计系数 × 元素特殊系数
 *
 * 2. 累计系数：每触发一次该属性异常，下一管的积蓄上限比上次多2%（向下取整）
 *    即第N管的累计系数 ≈ 1.02^N，最多到1.02^9（第10管起不再增加）
 *
 * 3. 元素特殊系数：
 *    - 冰/火/电/以太：正常，无特殊系数
 *    - 物理：始终多20%（×1.2）
 *    - 风：第1管为基础值的50%，第2管为90%，第3管起与火电一致
 *
 * 4. 累积阈值比较：因为每管上限不同，不能用"总积蓄值 ÷ 固定上限"
 *    预计算累积阈值（前缀和）：threshold[N] = Σ cap[0..N]
 *    比较总积蓄值 >= threshold[N] × boss系数 × 危局系数 即可得到触发管数
 *    与逐管扣减数学等价，但更直观
 *
 * 5. 紊乱：新异常覆盖老异常时触发（需要不同属性异常交替覆盖）
 *    紊乱次数 = min(sum - 1, 2 × (sum - max))
 *      sum = 所有元素触发次数之和，max = 最大元素触发次数
 *      sum-1 = 序列最大覆盖次数（最后一个异常不被覆盖）
 *      2×(sum-max) = 非多数元素能分隔的多数元素次数
 *    验证：6火10电 → sum=16, max=10 → min(15, 12)=12 ✓
 *         4火4电 → sum=8, max=4 → min(7, 8)=7 ✓（旧公式多算1次）
 *
 * 6. 乱流（风属性）：风化窗口内其他元素的触发改走乱流（按风化覆盖率 windCoverageRate 拆窗，非风窗口照常）
 *    风化窗口内 DoT / 冻结不结算（被乱流吸收）——伤害侧规则单源 windEffectiveTriggerCount（r713 订正旧注「DoT伤害归零」）
 *    乱流由风底属性提供者结算，结算区用风属性角色面板；风蚀 +150% 只认维琳娜（CC-D3）
 *    异常质量来自非风角色，T = 非风异常默认持续时间（风化不被覆盖）
 *    乱流继承异常增伤和异常暴击
 *    乱流3秒CD；单次30秒风化可容纳10次，计算器按多次风化窗口合并，不封顶
 *
 * 7. 异常覆盖率：
 *    总DoT时间 = Σ(各元素触发次数 × 该元素默认持续时间)
 *    有效DoT时间 = 总DoT时间 - boss无敌时间
 *    覆盖率 = 有效DoT时间 / 总战斗时间
 */
import type { PanelValues } from '@/types/catalog'
import type {
  AnomalyProgress, AnomalyContribution,
  AnomalyCoverageResult,
  AnomalyElementTriggers, CoweringConfig, DamageCalcConfig, DisorderApproximationOption,
} from '@/types/resource'
import { fmt } from '@/utils/format'
import { getBaseElement, anomalyBuildUpAfterMasteryAndEfficiency } from '@/data/anomalyElement'
import { enemyResistanceOf, panelElementStat } from '@/utils/elementStatKeys'
import { expectedCritMultiplier } from '@/data/critMultiplier'
import { TRANSFERRED_BUILD_UP_MOVE_IDS } from '@/data/transferredAnomalyMoves'
import { LEVEL_MULT_60, defenseMultiplierDetail, resistanceMultiplierDetail } from '../damageMultipliers'
import { enemyResReductionOf, selfResIgnoreOf } from '@/core/resistanceChannels'
import { ANOMALY_DECIBEL_BONUS, DISORDER_DECIBEL_BONUS, TURBULENCE_DECIBEL_BONUS } from '@/data/anomalyDecibelBonuses'
import {
  ANOMALY_DURATION, ANOMALY_TICK, BUILDUP_CAP_TABLE, BUILDUP_THRESHOLD_TABLE, DISORDER_BASE_MULTIPLIER, MAX_CAP_INDEX,
} from './scenarioRows'
// 临时兼容转出：仅绕开 convergence.ts / roundInputs.ts（并行 WIP）与 aggregateDot.ts（未跟踪他人文件）。
// 退出条件：上述 owner 落定并把 import 直指 scenarioRows 后，删除本行；clean 消费方不得再走 helpers。
export { ANOMALY_DURATION, BUILDUP_THRESHOLD_TABLE } from './scenarioRows'

declare module '@/types/catalog' {
  interface PanelValues {
    /** 轴 Buff 冰/碎冰专属暴击率（百分比）；缺省等价于 0，不写入通用 anomalyCritRate。 */
    iceBreakCritRate?: number
    /** 轴 Buff 冰/碎冰专属暴击伤害（百分比）；缺省等价于 0，不写入通用 anomalyCritDmg。 */
    iceBreakCritDmg?: number
  }
}

// ============ 异常按跳计价（紊乱 / 乱流 / DoT 共用） ============

/** 元素的默认异常持续时间（秒）：变种按基础元素取，表里没有的元素按 10 秒（兜底只写在这里） */
export function defaultAnomalyDuration(element: string): number {
  return ANOMALY_DURATION[getBaseElement(element)] ?? 10
}

export interface AnomalyTickProfile {
  tickCount: number
  tickInterval: number
  tickMultiplier: number
  remainingTickMultiplier: number
}

/** 被覆盖元素的 tick 查询唯一出口；trigger 元素与 age_elapsed 都不得进入这里。 */
export function anomalyTickProfile(baseElement: string, remainingTime: number): AnomalyTickProfile {
  const tick = ANOMALY_TICK[baseElement] ?? ANOMALY_TICK.ice
  const tickCount = Math.floor(remainingTime / tick.tickInterval)
  return {
    tickCount,
    tickInterval: tick.tickInterval,
    tickMultiplier: tick.tickMultiplier,
    remainingTickMultiplier: tickCount * tick.tickMultiplier,
  }
}

/** 被覆盖异常剩余 T 秒按跳折算的倍率（%）= floor(T / tickInterval) × tickMultiplier；紊乱与乱流共用，表里没有的元素按冰 */
export function remainingTickMultiplier(baseElement: string, T: number): number {
  return anomalyTickProfile(baseElement, T).remainingTickMultiplier
}

// ============ 类型定义 ============

/** 招式执行记录（扩展，含 anomaly_buildup 和 element） */
export interface AnomalySkillExecution {
  moveId: string
  moveName: string
  slot: number
  count: number
  /** 基础异常积蓄值 */
  baseBuildUp: number
  /** 招式元素 */
  element: string
  /** 行级异常积蓄效率加成（%）：进「异常积蓄效率区」与面板/元素效率**加算**（非独立乘区）。
   *  招式限定用（如格莉丝电能强化只加特殊技/强特两行）；由 transformSkillExecutions 或提取器写入 */
  buildUpEfficiencyBonusPct?: number
  /** 招式类型（normalizeResourceSkillType 口径）：失衡内积蓄的连携限定加成按此判定 */
  skillType?: string
  /** 本行招式限定增伤（%，进增伤区加算，从 SkillExecution.dmgBonus 携带）。
   *  异常结算通过积蓄占比加权吃到该增伤（通用逻辑 2026-08-27）。 */
  dmgBonus?: number
}

/**
 * 积蓄池计算输入（扩展）
 *
 * 在原有基础上新增覆盖率、紊乱伤害、乱流伤害所需参数
 */
export interface AnomalyPoolInput {
  /** 全队招式执行计划 */
  executions: AnomalySkillExecution[]
  /**
   * 开局空窗（秒）：0 → 首次成功施加属性异常之间没有任何异常状态的时间。
   * **配装/打法相关的输入，不是常数**：不设默认值（默认 0 = 旧行为逐位不变），
   * 由用户标注后经编排层传入；只影响覆盖率展示与 DoT 时间账。
   */
  openingGapSeconds?: number
  /** 显式选择紊乱近似；缺省 undefined 逐位保持 legacy α。 */
  disorderApproximation?: DisorderApproximationOption
  /** 各角色的面板 */
  panels: PanelValues[]
  /** boss自身系数（影响积蓄上限，通常1-1.5） */
  bossCoeff?: number
  /** 危局异常系数（影响积蓄上限，通常1.1） */
  anomalyCoeff?: number
  /** 各元素异常积蓄抗性（百分比，如 { fire: 10, ice: 10 }） */
  enemyAnomalyResistances?: Record<string, number>
  /**
   * 各元素异常时长**追加秒数**（团队级通道：模块能力 `teamAnomalyDurationBonus`，如丽娜电 +3、柏妮思火 +3、卡芙卡感电 +3）。
   * 与 `getAnomalyDuration(panel)` 里的面板字段互补（两条通道互斥、不重叠，见 anomalyPanels.ts 头注释）。
   * ⚠ 不传 ⇒ 只吃面板时长（旧行为）；DoT 跳数侧一直走团队通道，两条通道必须同时喂，否则紊乱 T 与 DoT 会分裂。
   */
  elementDurationBonus?: Record<string, number>
  // ---- 以下为新增字段 ----
  /** 总战斗时间（秒）= `enemy.battleTime`（r726 起必填；缺省 180 只写在 store 的 defaultEnemy） */
  totalTime: number
  /** boss无敌时间（秒），默认0，用于覆盖率计算 */
  invincibleTime?: number
  /** 怪物防御值，默认953 */
  enemyDefense?: number
  /** 减防（全局debuff，百分比），默认0 */
  enemyDefReduction?: number
  /** 各元素伤害抗性（百分比，如 { fire: 10, ice: -20 }，负值=弱点），用于紊乱/乱流结算区 */
  enemyResistances?: Record<string, number>
  /** 减抗（全局debuff，百分比），默认0 */
  enemyResReduction?: number
  /** 是否处于失衡状态，默认false */
  stunned?: boolean | number
  /** 失衡易伤基础倍率，默认1.5 */
  stunMultiplier?: number
  /** 队伍中是否有风属性角色，默认false */
  hasWindChar?: boolean
  /** 风属性角色slot（用于乱流结算区计算），默认0 */
  windCharSlot?: number
  /** 畏缩配置（启用时计算畏缩固定 DOT 伤害和紊乱倍率加成；目前由爱丽丝开启） */
  coweringConfig?: CoweringConfig
  /** 赠送异常触发次数（不消耗异常条、不产生积蓄，但参与紊乱序列和伤害计算）。
   *  如 { 'physical_polar_assault': 5 } 表示赠送 5 次极性强击触发。 */
  giftedTriggerCounts?: Record<string, number>
  /** 赠送触发归属的槽位（用于 per-slot 统计和紊乱 applier 归属），默认 0 */
  giftedTriggerSlot?: number
  /**
   * **在队**角色机制模块 + 槽位（transformAnomalyPool 钩子注入积蓄 + 风蚀 anomalyCorrosion 查询）。生产 = `teamMechanicSlots(configStore.team)`（roundInputs.ts）。
   * r399 CC-373：原为 `agentMechanics`（**全部已注册**模块、无槽位）⇒ 模块只能靠面板标记自认在不在队；改名迫使调用点按新语义改。
   * CC-179（第 202 轮）改为**必填**：缺省曾静默跳过全部模块钩子（不注入积蓄、不结算风蚀），结果被悄悄改变；
   * 测试不需要模块时显式传 `[]`。
   */
  teamMechanics: readonly import('@/mechanics/types').TeamMechanic[]
}


// ============ 异常喧响归属辅助 ============

export function distributeIntegerByWeight(total: number, weights: number[]): number[] {
  const safeTotal = Math.max(0, Math.floor(total))
  const sumWeight = weights.reduce((sum, v) => sum + Math.max(0, v), 0)
  const result = weights.map(() => 0)
  if (safeTotal <= 0 || sumWeight <= 0) return result

  const raw = weights.map(v => (Math.max(0, v) / sumWeight) * safeTotal)
  let used = 0
  const fractions = raw.map((v, i) => {
    const base = Math.floor(v)
    result[i] = base
    used += base
    return { i, fraction: v - base }
  })

  fractions.sort((a, b) => b.fraction - a.fraction)
  let remaining = safeTotal - used
  for (const item of fractions) {
    if (remaining <= 0) break
    result[item.i] += 1
    remaining--
  }

  return result
}

/** 单个元素在一个施加槽位上的异常触发次数。 */
interface AnomalyTriggerShare {
  element: string
  slot: number
  count: number
}

/** 异常触发在「元素 × 施加槽位」上的分配；每槽总数与耀变载体共用这一份。 */
export function calcAnomalyTriggerShares(perElement: AnomalyProgress[], slotCount: number): AnomalyTriggerShare[] {
  const shares: AnomalyTriggerShare[] = []
  for (const prog of perElement) {
    const weights = Array(slotCount).fill(0)
    for (const contrib of prog.contributions) {
      weights[contrib.slot] = (weights[contrib.slot] ?? 0) + contrib.totalBuildUp
    }
    const totalWeight = weights.reduce((s, v) => s + Math.max(0, v), 0)
    const counts = totalWeight <= 0 && prog.perSlotTriggerCounts
      ? Array.from({ length: slotCount }, (_, slot) => prog.perSlotTriggerCounts[slot] ?? 0)
      : distributeIntegerByWeight(prog.triggerCount, weights)
    for (let slot = 0; slot < slotCount; slot++) {
      shares.push({ element: prog.element, slot, count: counts[slot] ?? 0 })
    }
  }
  return shares
}

export function calcPerSlotAnomalyTriggers(perElement: AnomalyProgress[], slotCount: number): number[] {
  const perSlot = Array(slotCount).fill(0)
  for (const share of calcAnomalyTriggerShares(perElement, slotCount)) {
    perSlot[share.slot] += share.count
  }
  return perSlot
}

/** 紊乱事件分配的输入：参与交替的元素、各自触发次数与施加者槽位 */
export type DisorderElementInput = AnomalyElementTriggers
/** 一个元素在整局里被覆盖（触发紊乱）的计划：被覆盖 `events` 次，每次由 `triggerSlot` 触发 */
export interface DisorderEventPlan { element: string; applierSlot: number; triggerSlot: number; events: number }

/**
 * 紊乱事件分配规则（CC-487，唯一出处；此前 calcPerSlotDisorderTriggers / calcDisorderDamage 各写一份）：
 * ① 总次数按元素**均分**，余数从前往后每元素 +1（简化：2 种元素各被覆盖 disorderCount/2 次）；
 * ② 触发者 = 覆盖当前元素的那个元素的施加者——2 种元素取另一个，3+ 种取**触发次数最多**的其他元素
 *    （严格大于才换，并列取先出现者；无其他元素时回落为自己的施加者）。
 * 少于 2 种元素或次数 ≤ 0 ⇒ 空计划。
 */
export function planDisorderEvents(elements: DisorderElementInput[], disorderCount: number): DisorderEventPlan[] {
  if (disorderCount <= 0 || elements.length < 2) return []
  const eventsPerElement = Math.floor(disorderCount / elements.length)
  let remainingEvents = disorderCount - eventsPerElement * elements.length
  const plan: DisorderEventPlan[] = []
  for (let i = 0; i < elements.length; i++) {
    let triggerSlot = elements[i].applierSlot
    let bestTriggerCount = -1
    for (let j = 0; j < elements.length; j++) {
      if (j === i) continue
      if (elements[j].triggerCount > bestTriggerCount) {
        bestTriggerCount = elements[j].triggerCount
        triggerSlot = elements[j].applierSlot
      }
    }
    const events = eventsPerElement + (remainingEvents > 0 ? 1 : 0)
    if (remainingEvents > 0) remainingEvents--
    plan.push({ element: elements[i].element, applierSlot: elements[i].applierSlot, triggerSlot, events })
  }
  return plan
}

export function calcPerSlotDisorderTriggers(
  elements: DisorderElementInput[],
  disorderCount: number,
  slotCount: number,
): number[] {
  const perSlot = Array(slotCount).fill(0)
  for (const { triggerSlot, events } of planDisorderEvents(elements, disorderCount)) {
    perSlot[triggerSlot] = (perSlot[triggerSlot] ?? 0) + events
  }
  return perSlot
}

/** 各槽「自己触发」的异常/紊乱/乱流喧响（不含队友伴随；CC-230 随 AnomalyPoolResult.perSlotOwnBonus 带出供展示拆解） */
export function calcPerSlotAnomalyOwnDecibel(
  perSlotAnomalyTriggers: number[],
  perSlotDisorderTriggers: number[],
  perSlotTurbulenceTriggers: number[] = [],
): number[] {
  const slotCount = Math.max(
    perSlotAnomalyTriggers.length,
    perSlotDisorderTriggers.length,
    perSlotTurbulenceTriggers.length,
  )
  return Array.from({ length: slotCount }, (_, i) =>
    (perSlotAnomalyTriggers[i] ?? 0) * ANOMALY_DECIBEL_BONUS
    + (perSlotDisorderTriggers[i] ?? 0) * DISORDER_DECIBEL_BONUS
    + (perSlotTurbulenceTriggers[i] ?? 0) * TURBULENCE_DECIBEL_BONUS)
}

// ============ 积蓄计算函数（原有，保持不变） ============

/**
 * 获取指定元素在指定触发次数时的积蓄上限（不含boss系数和危局系数）
 * @param element 元素
 * @param triggerCount 已触发该元素异常的次数（0 = 第一管）
 * @returns 基础积蓄上限
 */
function getBaseBuildUpCap(element: string, triggerCount: number): number {
  const baseElement = getBaseElement(element)
  const table = BUILDUP_CAP_TABLE[baseElement]
  if (!table) {
    // 未知元素（如辉光 lumiflux），默认用冰火电以太的表
    const defaultTable = BUILDUP_CAP_TABLE.ice
    return defaultTable[Math.min(triggerCount, MAX_CAP_INDEX)]
  }
  return table[Math.min(triggerCount, MAX_CAP_INDEX)]
}

/**
 * 获取指定元素在指定触发次数时的实际积蓄上限
 * @param element 元素
 * @param triggerCount 已触发次数
 * @param bossCoeff boss自身系数（用户输入，通常1-1.5）
 * @param anomalyCoeff 危局异常系数（用户输入，通常1.1）
 * @returns 实际积蓄上限
 */
function getBuildUpCap(
  element: string,
  triggerCount: number,
  bossCoeff: number,
  anomalyCoeff: number,
): number {
  return getBaseBuildUpCap(element, triggerCount) * bossCoeff * anomalyCoeff
}


/**
 * 计算单次招式的实际异常积蓄值
 *
 * 本函数是异常积蓄的**唯一活实现**。`damage.ts` 曾有一个同名的 `calcAnomalyBuildUp`，
 * 于 R33（2026-09-18）删除——它全仓零引用，且口径已与本函数**分叉**（本函数含行级
 * `rowEfficiencyBonusPct`、`Math.floor(mastery)` 等，见下），留着会让人以为它才是权威。
 */
export function calcPerHitBuildUp(
  baseBuildUp: number,
  panel: PanelValues,
  enemyAnomalyResistance: number,
  element: string,
  rowEfficiencyBonusPct = 0,
): number {
  // 异常掌控区（floor(anomalyMastery) / 100，无上限）× 异常积蓄效率区（面板 + 元素 + 行级招式限定，全部**加算**）
  // CC-429：两区搬到 data/anomalyElement#anomalyBuildUpAfterMasteryAndEfficiency，与 StatPanel「当前面板积蓄乘数」同源
  const afterEff = anomalyBuildUpAfterMasteryAndEfficiency(baseBuildUp, panel, element, rowEfficiencyBonusPct)

  // 异常积蓄抗性区
  const anomalyResRed = panel.enemyAnomalyResReduction + getElementEnemyAnomalyResReduction(panel, element)
  const effectiveRes = enemyAnomalyResistance - anomalyResRed
  const afterRes = afterEff * (1 - effectiveRes / 100)

  return afterRes
}

/**
 * 通过累积阈值比较计算触发次数
 *
 * 预计算了各元素的累积阈值（前缀和），直接比较总积蓄值落在哪个区间：
 *   totalBuildUp >= threshold[0] → 至少1管
 *   totalBuildUp >= threshold[1] → 至少2管
 *   ...
 *
 * 超过表中最大管数后，第10管起上限不再增加，用固定上限继续计算
 *
 * @param totalBuildUp 该元素的总积蓄值
 * @param element 元素
 * @param bossCoeff boss系数
 * @param anomalyCoeff 危局异常系数
 * @returns { triggerCount, lastCap } 触发次数和下一管的上限（用于展示）
 */
export function simulateTriggerCount(
  totalBuildUp: number,
  element: string,
  bossCoeff: number,
  anomalyCoeff: number,
): { triggerCount: number; lastCap: number } {
  const baseElement = getBaseElement(element)
  const thresholds = BUILDUP_THRESHOLD_TABLE[baseElement] ?? BUILDUP_THRESHOLD_TABLE.ice
  const coeff = bossCoeff * anomalyCoeff

  let triggerCount = 0

  // 逐档比较：总积蓄值 >= 累积阈值 × 系数 → 达到该管
  for (let i = 0; i < thresholds.length; i++) {
    if (totalBuildUp >= thresholds[i] * coeff) {
      triggerCount = i + 1
    } else {
      break
    }
  }

  // 超过表中最大管数（10管）后，上限不再增加，用固定上限继续计算
  if (triggerCount >= thresholds.length) {
    const maxCap = getBaseBuildUpCap(element, MAX_CAP_INDEX) * coeff
    const excessThreshold = thresholds[thresholds.length - 1] * coeff
    triggerCount += Math.floor((totalBuildUp - excessThreshold) / maxCap)
  }

  const lastCap = getBuildUpCap(element, triggerCount, bossCoeff, anomalyCoeff)
  return { triggerCount, lastCap }
}

// ============ 伤害计算辅助函数（新增） ============

/** 圆整数值（通过 fmt 格式化后转回数字） */
export function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0
  // fmt 返回带千分位的字符串，去除逗号后转回数字
  return Number(fmt(value, decimals).replace(/,/g, ''))
}

/** 获取面板中指定元素的伤害加成（百分比，CC-338 转调 panelElementStat） */
export function getElementDmgBonus(panel: PanelValues, element: string): number {
  return panelElementStat(panel, 'dmg', element)
}

export function getElementEnemyDefReduction(panel: PanelValues, element: string): number {
  return panelElementStat(panel, 'enemyDef', element)
}

/** 积蓄抗性：frostfire 经 resolveStatElement 按冰族读（用户口径 2026-09-05，CC-338 转调 panelElementStat） */
export function getElementEnemyAnomalyResReduction(panel: PanelValues, element: string): number {
  return panelElementStat(panel, 'enemyAnomalyRes', element)
}

export function getAnomalyDuration(panel: PanelValues, element: string): number {
  const baseElement = getBaseElement(element)
  const elementBonus = baseElement === 'physical'
    ? panel.physicalAnomalyDurationBonusSeconds
    : baseElement === 'fire'
      ? panel.fireAnomalyDurationBonusSeconds
      : baseElement === 'electric'
        ? panel.electricAnomalyDurationBonusSeconds
        : baseElement === 'ether'
          ? panel.etherAnomalyDurationBonusSeconds
          : baseElement === 'wind'
            ? panel.windAnomalyDurationBonusSeconds
            : 0
  return defaultAnomalyDuration(baseElement)
    + panel.anomalyDurationBonusSeconds
    + elementBonus
}

/**
 * 防御乘区（转调 `../damageMultipliers#defenseMultiplierDetail`，CC-219）
 *
 * 公式（来源：啵啵獭第八期穿透防御学）：
 *   有效防御 = max(0, 怪物防御 × (1 - 穿透率/100) × (1 - 减防/100) - 穿透值)
 *   防御区 = 794 / (有效防御 + 794)
 *
 * 穿透值 = 角色穿透值 + 敌方固定防御降低（两者本质相同，加算）
 */
export function calcDefenseMultiplier(
  enemyDefense: number,
  enemyDefReduction: number,
  enemyDefFlatReduction: number,
  penRatio: number,
  penFlat: number,
): number {
  return defenseMultiplierDetail(enemyDefense, enemyDefReduction, enemyDefFlatReduction, penRatio, penFlat).multiplier
}

/**
 * 抗性乘区
 *
 * 异常伤害、紊乱、乱流使用伤害抗性表
 * multiplier = 1 - effectiveRes / 100，不设上限
 */
export function calcResistanceMultiplier(
  baseResistance: number,
  resReduction: number,
): number {
  return resistanceMultiplierDetail(baseResistance, resReduction).multiplier
}

/**
 * 失衡易伤乘区
 *
 * 公式（来源：damage.ts calcStunMultiplier）：
 *   未失衡时返回1
 *   失衡时 = max(0, baseStunMultiplier + (stunBonus + stunBonusAlways) / 100)
 *   受 stunCapAlways 上限约束
 */
export function calcStunMultiplier(
  baseStunMultiplier: number,
  stunBonus: number,
  stunBonusAlways: number,
  stunCapAlways: number,
  stunned: boolean | number,
): number {
  // Always 通道（扳机35%/55%）在非失衡时也贡献：1 + alwaysBonus / 100
  const alwaysClamped = stunCapAlways > 0 ? Math.min(stunBonusAlways, stunCapAlways) : stunBonusAlways
  const alwaysMult = 1 + alwaysClamped / 100
  // boolean: false → alwaysMult, true → 满乘区
  // number: 覆盖率 0-1 → alwaysMult + (满乘区 − alwaysMult) × coverage
  if (typeof stunned === 'boolean') {
    if (!stunned) return alwaysMult
    let bonus = stunBonus + stunBonusAlways
    if (stunCapAlways > 0) bonus = Math.min(bonus, stunCapAlways)
    return Math.max(0, baseStunMultiplier + bonus / 100)
  }
  // number = coverage 0-1
  const cov = Math.max(0, Math.min(1, stunned))
  if (cov <= 0) return alwaysMult
  let bonus = stunBonus + stunBonusAlways
  if (stunCapAlways > 0) bonus = Math.min(bonus, stunCapAlways)
  const fullStunMult = Math.max(0, baseStunMultiplier + bonus / 100)
  // Always 通道全时段生效；stunBonus 和 baseStunMultiplier 仅失衡窗口内
  return alwaysMult + (fullStunMult - alwaysMult) * cov
}

/** 面板上参与失衡易伤区的三个字段（CC-489） */
export type StunVulnPanelFields = Pick<PanelValues, 'stunDmgMultiplierBonus' | 'stunDmgMultiplierBonusAlways' | 'stunDmgMultiplierBonusCapAlways'>

/**
 * 失衡易伤乘区——面板入口：从面板读「失衡易伤 / Always 通道 / Always 上限」三字段再转 `calcStunMultiplier`。
 * 引擎侧（core / mechanics）按面板算失衡易伤一律走这里；CC-489 前 core/damage.ts ×2、本文件紊乱/乱流结算 ×2、
 * remielle 耀变 ×1 各自展开三参（5 份）——新增一条面板通道时 5 处都得改。
 */
/**
 * 紊乱专属失衡易伤（卡芙卡 1651 核心被动，2026-11-16）：未失衡 ×(1+值%)；失衡取 max(当前倍率, 1+值%)。
 * 单一来源：直伤/异常结算（core/damage.ts）与紊乱池结算（calcEnemySideMultiplier）都调本函数。
 */
export function applyDisorderStunVuln(baseStunMult: number, stunned: boolean | number, vuln: number): number {
  const v = Math.max(0, vuln)
  if (v <= 0) return baseStunMult
  return stunned ? Math.max(baseStunMult, 1 + v / 100) : baseStunMult * (1 + v / 100)
}

export function calcPanelStunMultiplier(p: StunVulnPanelFields, baseStunMultiplier: number, stunned: boolean | number): number {
  return calcStunMultiplier(
    baseStunMultiplier,
    p.stunDmgMultiplierBonus,
    p.stunDmgMultiplierBonusAlways,
    p.stunDmgMultiplierBonusCapAlways,
    stunned,
  )
}

/**
 * 敌方侧三乘区合一：抗性区 × 易伤区 × 失衡易伤区（紊乱 / 乱流结算共用；CC-489 前两处各写一份）。
 * 抗性基数与减抗合计由调用方按各自口径算好传入（紊乱查基础元素抗性；乱流查非风元素抗性并加乱流无视抗性）。
 * 乘法顺序 res × dmgTaken × stun 与原两处一致（zd 逐位）。直伤/异常结算（core/damage.ts）要逐区出分解行，不走这里。
 */
export function calcEnemySideMultiplier(
  p: PanelValues,
  baseResistance: number,
  totalResReduction: number,
  stunned: boolean | number,
  stunMultiplier: number,
  /** 紊乱专属失衡易伤（0 = 不启用）：未失衡 ×(1+值%)；失衡取 max(当前倍率, 1+值%)。卡芙卡 1651 核心被动 */
  disorderStunVuln = 0,
): number {
  const resMult = calcResistanceMultiplier(baseResistance, totalResReduction)
  const dmgTakenMult = 1 + p.enemyDamageTakenBonus / 100
  const stunMult = applyDisorderStunVuln(calcPanelStunMultiplier(p, stunMultiplier, stunned), stunned, disorderStunVuln)
  return resMult * dmgTakenMult * stunMult
}

/** 异常暴击口径：暴击率 / 暴击伤害 / 标签前缀（`getAnomalyCritStats` 的产出；异放等事件可整体覆盖） */
export interface AnomalyCritStats { rate: number; dmg: number; labelPrefix: string }

/**
 * 异常暴击率/暴伤提取（单一来源，CC-338）：
 * 同时服务 `core/damage.ts#calcAnomalyDamage`（直伤/异放/异常结算）与 `calcAnomalyCritExpect`（乱流结算）。
 * 物理族（含 physical_polar_assault）额外读取 assaultCritRate / assaultCritDmg，且默认继承自身触发强击暴伤
 * `selfAssaultCritDmgBonus`（简潜能觉醒·致命舞步；乱流传 `includeSelfAssaultBonus: false`）。
 * 冰/碎冰额外读取独立 iceBreakCritRate / iceBreakCritDmg；均不映射到通用异常暴击字段。
 *
 * @fact engine:axisBuff/iceBreakCritRate冰碎冰专属 口径: iceBreakCritRate 只在 getBaseElement(element)=ice 时加入异常暴击率，不写通用 anomalyCritRate，火等其他元素不读取 | 据 lead轴Buff缺失通道修复brief@2026-12-09·复核@2026-12-09 | 验 src/composables/__tests__/axisBuffChannelMissingChannels.test.ts | 锚 src/core/anomalyPool/helpers.ts#getAnomalyCritStats | 信 确认 | ⟳复核: iceBreakCritRate或元素暴击通道变化时，重跑缺失通道2项，确认冰=50、火=0、通用=0 | 到期 2027-03-31
 * @fact engine:axisBuff/iceBreakCritDmg冰碎冰专属 口径: iceBreakCritDmg 只在 getBaseElement(element)=ice 时加入异常暴击伤害，不写通用 anomalyCritDmg，火等其他元素不读取 | 据 lead轴Buff剩余6字段修复brief@2026-12-09·复核@2026-12-09 | 验 src/composables/__tests__/axisBuffRemainingChannels.test.ts + src/composables/__tests__/axisBuffChannelTeamIntegration.test.ts | 锚 src/core/anomalyPool/helpers.ts#getAnomalyCritStats | 信 确认 | ⟳复核: iceBreakCritDmg或异常暴伤通道变化时，重跑Remaining2项与TeamIntegration3项，确认冰=50、火=0、通用=0且碎冰精确1.5倍 | 到期 2027-03-31
 */
export function getAnomalyCritStats(
  panel: PanelValues,
  element?: string,
  sourcePanel?: PanelValues,
  options?: { includeSelfAssaultBonus?: boolean },
): AnomalyCritStats {
  const assaultSource = sourcePanel ?? panel
  const baseElement = element ? getBaseElement(element) : undefined
  const isAssault = baseElement === 'physical'
  const iceBreakRate = baseElement === 'ice' ? (panel.iceBreakCritRate ?? 0) : 0
  const iceBreakDmg = baseElement === 'ice' ? (panel.iceBreakCritDmg ?? 0) : 0
  const rate = panel.anomalyCritRate + iceBreakRate + (isAssault ? assaultSource.assaultCritRate : 0)
  const selfAssaultBonus = options?.includeSelfAssaultBonus === false
    ? 0
    : assaultSource.selfAssaultCritDmgBonus
  const dmg = panel.anomalyCritDmg + iceBreakDmg + (isAssault ? assaultSource.assaultCritDmg + selfAssaultBonus : 0)
  const labelPrefix = isAssault && (assaultSource.assaultCritRate !== 0 || assaultSource.assaultCritDmg !== 0)
    ? '强击/异常暴击'
    : '异常暴击'
  return { rate, dmg, labelPrefix }
}

/**
 * 计算异常暴击乘区（期望模式）
 *
 * 期望暴击乘区 = 1 + min(100, max(0, 暴击率)) / 100 × (暴击伤害 / 100)
 */
export function calcAnomalyCritExpect(
  panel: PanelValues,
  element?: string,
  sourcePanel?: PanelValues,
  options?: { includeSelfAssaultBonus?: boolean },
): number {
  const { rate, dmg } = getAnomalyCritStats(panel, element, sourcePanel, options)
  return expectedCritMultiplier(rate, dmg)
}

/**
 * 计算异常质量（基础部分，来自异常施加者）
 *
 * 公式：
 *   mass = atk × (multiplier/100) × (1 + 增伤/100) × (1 + 精通/100) × (1 + 异常增伤/100) × 防御区 × 等级区
 *
 * 各乘区来源：
 *   - atk, 增伤, 精通, 异常增伤, 穿透率, 穿透值：来自异常施加者面板
 *   - 防御区：使用施加者的穿透率/穿透值 + 全局减防
 *   - 等级区：60级固定 ×2
 *
 * @param panel 异常施加者面板
 * @param multiplier 紊乱/乱流倍率（百分比，如525表示525%）
 * @param element 被覆盖的异常元素
 * @param enemyDefense 怪物防御
 * @param enemyDefReduction 全局减防（百分比）
 * @param includeAnomalyDmg 是否包含异常增伤区（紊乱=否，因为紊乱使用独立的 disorderDamageBonus；其他异常伤害=是）
 */
export function calcAnomalyMass(
  panel: PanelValues,
  multiplier: number,
  element: string,
  enemyDefense: number,
  enemyDefReduction: number,
  includeAnomalyDmg = true,
): number {
  const p = panel

  // 1. 基础伤害 = 攻击 × 倍率（百分比转小数）
  const baseDmg = p.atk * (multiplier / 100)

  // 2. 增伤区（通用 + 元素伤害）
  const elementDmg = getElementDmgBonus(p, element)
  const dmgBonus = p.dmgBonus
  const afterDmgBonus = baseDmg * (1 + (elementDmg + dmgBonus) / 100)

  // 3. 异常精通区（无上限）
  const anomalyProf = p.anomalyProficiency
  const afterProf = afterDmgBonus * (anomalyProf / 100)

  // 4. 异常增伤区（来自施加者面板）
  //    紊乱结算时不继承此区（使用 disorderDamageBonus 替代），因此紊乱调用传 false
  //    乱流继承此区但已通过 calcTurbulenceSettlement 独立计算，因此乱流调用也传 false（避免重复）
  let afterAnomalyDmg = afterProf
  if (includeAnomalyDmg) {
    const anomalyDmgBonus = p.anomalyDmgBonus
    afterAnomalyDmg = afterProf * (1 + anomalyDmgBonus / 100)
  }

  // 5. 防御乘区（使用施加者自己的通用/元素减防、穿透率/穿透值 + 兼容传入的全局减防）
  const totalDefReduction = enemyDefReduction + p.enemyDefReduction + p.enemyAnomalyDefReduction + getElementEnemyDefReduction(p, element)
  const defMult = calcDefenseMultiplier(
    enemyDefense,
    totalDefReduction,
    p.enemyDefFlatReduction,
    p.penRatio,
    p.penFlat,
  )
  const afterDef = afterAnomalyDmg * defMult

  // 6. 等级系数（60级 = 2）
  const afterLevel = afterDef * LEVEL_MULT_60

  return afterLevel
}

/**
 * 计算紊乱结算区乘数（不继承异常增伤和异常暴击）
 *
 * 结算区 = 抗性区 × 易伤区 × 失衡易伤区
 *
 * 注意：紊乱不继承异常增伤(anomalyDmgBonus)和异常暴击(anomalyCritRate/anomalyCritDmg)
 * 结算区来自触发者面板 + 全局debuff
 *
 * @param triggerPanel 触发者面板（覆盖异常的角色）
 * @param element 被覆盖的异常元素（用于查找boss抗性）
 * @param enemyResistances 各元素伤害抗性（boss有偏好，如火抗冰弱）
 * @param enemyResReduction 全局减抗（百分比）
 * @param stunned 是否处于失衡状态
 * @param stunMultiplier 失衡易伤基础倍率
 */
export function calcDisorderSettlement(
  triggerPanel: PanelValues,
  element: string,
  enemyResistances: Record<string, number>,
  enemyResReduction: number,
  stunned: boolean | number,
  stunMultiplier: number,
): number {
  const p = triggerPanel

  // 1–3. 抗性区（按属性口径元素查伤害抗性：变种读基础、烈霜读冰，与下一行的元素减抗同口径）× 易伤区 × 失衡易伤区
  //      三通道（2026-11-09）：紊乱属异常族 ⇒ 吃「通用（怪物身上减抗）+ 异常无视」，**不吃**直伤无视。
  const baseRes = enemyResistanceOf(enemyResistances, element)
  const totalResReduction = enemyResReduction + enemyResReductionOf(p, element)
    + selfResIgnoreOf(p, 'anomaly', element)
  const enemyMult = calcEnemySideMultiplier(p, baseRes, totalResReduction, stunned, stunMultiplier, p.disorderStunVuln)

  // 紊乱只吃紊乱增伤区 + 紊乱暴击专属区（不继承普通异常增伤和异常暴击）
  const disorderDmgMult = 1 + p.disorderDamageBonus / 100
  const disorderCritMult = 1 + Math.max(0, p.disorderCritDmg) / 100
  return enemyMult * disorderDmgMult * disorderCritMult
}

/**
 * 获取指定元素的主要施加者slot（积蓄贡献最大的slot）。
 * 柚叶彩糖花火/·极（1411020/1411021）的十人十色转积蓄仍计入总池与逐槽触发权重，
 * 但不参与异常伤害施加者候选；其它柚叶招式与其它角色贡献不按槽位误排。
 * 候选全被排除时回退原贡献，空贡献仍回退槽0；并列仍取首个达到最大值的槽位。
 * 这些边界仅保留既有稳定技术行为，不宣称真实游戏的并列/全柚叶归属已裁决。
 */
export function getMainApplierSlot(contribs: AnomalyContribution[]): number {
  if (!contribs || contribs.length === 0) return 0
  const eligible = contribs.filter(c => !TRANSFERRED_BUILD_UP_MOVE_IDS.has(c.moveId))
  const candidates = eligible.length > 0 ? eligible : contribs
  const slotMap = new Map<number, number>()
  for (const c of candidates) {
    slotMap.set(c.slot, (slotMap.get(c.slot) ?? 0) + c.totalBuildUp)
  }
  let maxSlot = candidates[0].slot
  let maxBuildUp = 0
  for (const [slot, buildup] of slotMap) {
    if (buildup > maxBuildUp) {
      maxBuildUp = buildup
      maxSlot = slot
    }
  }
  return maxSlot
}

// ============ 异常覆盖率计算（新增） ============

/**
 * 风化窗口内不结算的异常伤害（r713 单一来源）：DoT（灼烧 / 感电 / 侵蚀）与冻结（→ 碎冰）靠异常状态持续出伤，
 * 风化状态期间被乱流吸收 ⇒ 只按非风窗口 `(1 − windCoverageRate)` 折算；强击 / 极性强击是即时事件、风化是自身，照常全额。
 * 消费者：伤害池标准异常行（`damagePoolAnomaly`）、柏妮思 6 命灼烧迸发（命中灼烧中的敌人才触发）。
 * 状态时长账（下方 `calcCoverage`）口径不同：所有非风**状态**都按非风窗口折算（含畏缩 / 霜寒），不走这里。
 */
const WIND_BLOCKED_DAMAGE_ELEMENTS: ReadonlySet<string> = new Set(['fire', 'electric', 'ether', 'ice'])
export function windEffectiveTriggerCount(element: string, triggerCount: number, windCoverageRate: number): number {
  return WIND_BLOCKED_DAMAGE_ELEMENTS.has(element) ? triggerCount * (1 - windCoverageRate) : triggerCount
}

/**
 * 计算异常状态覆盖率
 *
 * 公式：
 *   总DoT时间 = Σ(各元素触发次数 × 该元素默认持续时间)
 *   有效DoT时间 = 总DoT时间 - boss无敌时间
 *   覆盖率 = 有效DoT时间 / 总战斗时间
 *   各元素覆盖率 = 该元素DoT时间 / 总战斗时间
 *   物理覆盖率 = 物理元素DoT时间 / 总战斗时间（用于增幅失衡）
 *
 * @param elementTriggerCounts 各元素触发次数
 * @param totalTime 总战斗时间（秒）
 * @param invincibleTime boss无敌时间（秒）
 */
/**
 * 风化覆盖率（**单一事实源**，2026-11-28）。
 *
 * 语义：`min(风化次数 × 风化时长, 有效时间) / 有效时间` —— **封顶 1**。
 * 消费者两条，必须同一份值：
 *   ① `calcCoverage` 的 `windCoverageRate`（→ 伤害池标准异常行的 `windEffectiveTriggerCount`）
 *   ② `core/anomalyPool.ts` 的乱流次数（`turbulenceCount = Σ非风×rate` 与 `turbulenceCap`）
 *
 * 2026-11-28 前 ② 自己抄了一份同样的算式（两处各算一次）。改成一处后仍有隐患：**它读的是
 * 「次数 × 默认时长」**，而实测（逆向侧 6 场）风化状态是「挂上后只刷新不重挂」，实测时间占比
 * 0.810–0.920，而本式代入 6 场会得 1.064–1.255（封顶后恒 1）⇒ 量纲本身偏大。
 * 该偏差已登记为待裁决（不要在没重跑端到端前单方面改小，它会同时压低乱流次数与非风窗口）。
 *
 * ⟳复核: 用「状态窗实测覆盖率」（AbnormalBuff 连续链 / windswept_taken_multiplier 不回落）替换本式的
 * 「次数×30s」后，端到端重跑 6 场：若乱流次数与非风窗口折算同向下降且总量更贴实战，则把本式改成状态窗口径 |
 * 到期 2026-12-31
 */
export function windCoverageRateOf(
  elementTriggerCounts: Record<string, number>,
  totalTime: number,
  invincibleTime: number,
  elementDurations: Record<string, number> = {},
): number {
  const effectiveTime = Math.max(0, totalTime - invincibleTime)
  if (effectiveTime <= 0) return 0
  const windCount = elementTriggerCounts['wind'] ?? 0
  const windDuration = elementDurations['wind'] ?? ANOMALY_DURATION.wind
  return Math.min(windCount * windDuration, effectiveTime) / effectiveTime
}

export function calcCoverage(
  elementTriggerCounts: Record<string, number>,
  totalTime: number,
  invincibleTime: number,
  elementDurations: Record<string, number> = {},
  hasWindChar = false,
  /**
   * 被紊乱覆盖掉的 DoT 时间（秒，按元素）：该元素每次被覆盖损失 α_e × d_e。
   * 与 `calcDisorderDamage` 的 T = α_e × d_e 互补（不变式：已跳 DoT + α·d = d），防止同一段时间双计。
   */
  dotTimeLostPerElement: Record<string, number> = {},
  /**
   * 开局空窗（秒）：0 → 首次成功施加属性异常之间**没有任何异常状态**的时间。
   *
   * 为什么需要（用户口径 2026-11-29「前面 5-20 秒没有异常状态」）：
   * 引擎的覆盖率是「Σ(触发次数 × 时长) / 总时长」的**稳态**账——它默认第一次异常从 t=0 就挂着，
   * 于是开局那段空白也被算成「在烧」，覆盖率虚高。这个空窗**无法从触发次数反推**
   * （触发次数只由总积蓄决定，与时间分布无关），必须由外部给。
   *
   * ⚠ **它是配装/打法相关的输入，不是游戏常数**：实战实测跨队差异极大
   * （同队 B25/B26/B27 都是 15.8-16.4s，但别的队从 12s 到 156s 都有）。
   * ⇒ **不设默认值、不写死任何「典型值」**，由用户在资源利用率页按本场自己标注。
   *
   * 口径：**只减不增**。扣掉之后覆盖率可能变负 ⇒ clamp 到 0；上限仍是 1（不补）。
   * 结算顺序：先扣紊乱损失与无敌，再扣开局空窗（三者都是「这段时间没有 DoT」）。
   */
  openingGapSeconds = 0,
): AnomalyCoverageResult {
  // 风化实际覆盖率：风异常总时长 / 有效战斗时间，最高 1（单源 = windCoverageRateOf）
  const windCoverageRate = windCoverageRateOf(elementTriggerCounts, totalTime, invincibleTime, elementDurations)

  const perElementDoTTime: Record<string, number> = {}
  let totalDoTTime = 0

  for (const [element, count] of Object.entries(elementTriggerCounts)) {
    const duration = elementDurations[element] ?? defaultAnomalyDuration(element)
    // 风化覆盖的时间窗内非风状态不生效；其余时间按正常异常处理。
    const rawDotTime = element === 'wind'
      ? count * duration
      : hasWindChar
        ? count * duration * (1 - windCoverageRate)
        : count * duration
    // 被紊乱覆盖的实例不再计满：扣掉 α_e × d_e（每个被覆盖实例一处）
    const dotTime = Math.max(0, rawDotTime - (dotTimeLostPerElement[element] ?? 0))
    perElementDoTTime[element] = dotTime
    totalDoTTime += dotTime
  }

  // 开局空窗夹到 [0, totalTime]：超过总时长视为「整场都没进入异常」，扣满即 0。
  // 非有限值（NaN / ±Infinity）一律当 0：脏输入只会让覆盖率**回到旧行为**，不会凭空扣出一个假 0。
  const gapRaw = Number(openingGapSeconds)
  const gapClamped = Number.isFinite(gapRaw)
    ? Math.min(Math.max(0, gapRaw), Math.max(0, totalTime))
    : 0
  // ⚠ **有风属性时不扣**（用户口径 2026-11-29「有风属性的异常就不需要这个了，显然他们异常的乱流
  // 都可以被完全吃掉」）：风化窗口内非风异常本来就不生效（改走乱流），而乱流吃满 T，
  // 没有「开局空窗削减非风 DoT/紊乱总时间」这个效应。开了只会把已经有风队的结果压低。
  // ⇒ 门控在**调用方口径**上，不是靠用户记得把旋钮调回 0。
  const openingGap = hasWindChar ? 0 : gapClamped
  const effectiveDoTTime = Math.max(0, totalDoTTime - invincibleTime - openingGap)
  const coverageRate = totalTime > 0 ? Math.min(1, effectiveDoTTime / totalTime) : 0

  const perElementCoverageRate: Record<string, number> = {}
  for (const [element, dotTime] of Object.entries(perElementDoTTime)) {
    perElementCoverageRate[element] = totalTime > 0 ? Math.min(1, dotTime / totalTime) : 0
  }

  // 畏缩真实覆盖率（供失衡加成）= 畏缩覆盖率 × (1 − 其他异常覆盖率)，模拟异常状态互斥吞没
  // 畏缩总时间 = (正常强击次数 + 极性强击次数) × 单次畏缩时长（极强与普通畏缩不分开）
  const physicalStunCount = (elementTriggerCounts['physical'] ?? 0) + (elementTriggerCounts['physical_polar_assault'] ?? 0)
  const physicalDuration = elementDurations['physical'] ?? ANOMALY_DURATION.physical
  const physicalTotalTime = physicalStunCount * physicalDuration * (hasWindChar ? 1 - windCoverageRate : 1)
  const physCov = totalTime > 0 ? Math.min(1, Math.max(0, physicalTotalTime - invincibleTime) / totalTime) : 0
  // 其他异常覆盖率：非物理类（极强属于畏缩合并，不计数）
  let otherCoverage = 0
  for (const [elem, cov] of Object.entries(perElementCoverageRate)) {
    if (elem !== 'physical' && elem !== 'physical_polar_assault' && elem !== 'wind') otherCoverage += cov
  }
  otherCoverage = Math.min(1, otherCoverage)
  const physicalCoverageRate = physCov * (1 - otherCoverage)

  // 霜寒真实覆盖率（供敌人暴击伤害+10% buff）：冻结与烈霜合计
  // 霜寒总时间 = 冻结(ice)触发次数×持续时间 + 烈霜(frostfire)触发次数×持续时间
  const iceCount = elementTriggerCounts['ice'] ?? 0
  const frostfireCount = elementTriggerCounts['frostfire'] ?? 0
  const frostTotalTime = (
    iceCount * (elementDurations['ice'] ?? ANOMALY_DURATION.ice) +
    frostfireCount * (elementDurations['frostfire'] ?? ANOMALY_DURATION.frostfire)
  ) * (hasWindChar ? 1 - windCoverageRate : 1)
  const frostCov = totalTime > 0 ? Math.min(1, Math.max(0, frostTotalTime - invincibleTime) / totalTime) : 0
  let frostOtherCoverage = 0
  for (const [elem, cov] of Object.entries(perElementCoverageRate)) {
    if (elem !== 'physical' && elem !== 'physical_polar_assault' && elem !== 'wind' && elem !== 'ice' && elem !== 'frostfire') frostOtherCoverage += cov
  }
  frostOtherCoverage = Math.min(1, frostOtherCoverage)
  const frostCoverageRate = frostCov * (1 - frostOtherCoverage)

  return {
    perElementDoTTime,
    totalDoTTime,
    invincibleTime,
    effectiveDoTTime,
    totalTime,
    coverageRate,
    perElementCoverageRate,
    physicalCoverageRate,
    frostCoverageRate,
    windCoverageRate,
    openingGapSeconds: openingGap,
  }
}

// ============ 紊乱伤害计算（新增，无风属性时） ============

/**
 * 计算紊乱伤害详情（无风属性时）
 *
 * 实现简化：
 * - 每个元素的T使用该元素的默认持续时间（如烈霜20s，其余10s）
 *   角色专属延时（如雅20s烈霜）不会分给别人，只计入自己的紊乱T
 * - 每个元素的紊乱伤害用该元素的施加者面板计算异常质量
 * - 用触发者的面板计算结算区（含按元素抗性）
 * - 紊乱不继承异常增伤和异常暴击
 *
 * @param elements 参与紊乱的元素列表（element, triggerCount, applierSlot）
 * @param disorderCount 紊乱总次数
 * @param panels 各角色面板
 * @param config 伤害计算全局配置
 */
interface DisorderEventSettlement {
  anomalyMass: number
  settlementMultiplier: number
  disorderMultiplier: number
  damage: number
}

/** 单次紊乱的完整公式；不含全局异化乘子，也不依赖普通紊乱发生次数。 */
export function calcDisorderEventSettlement(
  element: string,
  applierPanel: PanelValues,
  triggerPanel: PanelValues,
  remainingTime: number,
  config: DamageCalcConfig,
  /** 候选 resolver 的同一 remainingTickMultiplier；缺省保留旧 floor。物理畏缩秒数 bonus 仍读 remainingTime。 */
  remainingTickMultiplierOverride?: number,
): DisorderEventSettlement {
  const baseElement = getBaseElement(element)
  let disorderMultiplier =
    (DISORDER_BASE_MULTIPLIER[baseElement] ?? DISORDER_BASE_MULTIPLIER.ice) +
    applierPanel.disorderBaseMultiplierBonus +
    (remainingTickMultiplierOverride ?? remainingTickMultiplier(baseElement, remainingTime))
  if (baseElement === 'physical' && config.coweringConfig) {
    disorderMultiplier += Math.min(
      remainingTime * config.coweringConfig.disorderBonusPerSec,
      config.coweringConfig.disorderBonusMax,
    )
  }
  const anomalyMass = calcAnomalyMass(
    applierPanel,
    disorderMultiplier,
    element,
    config.enemyDefense,
    config.enemyDefReduction,
    false,
  )
  const settlementMultiplier = calcDisorderSettlement(
    triggerPanel,
    element,
    config.enemyResistances,
    config.enemyResReduction,
    config.stunned,
    config.stunMultiplier,
  )
  return {
    anomalyMass,
    settlementMultiplier,
    disorderMultiplier,
    damage: anomalyMass * settlementMultiplier,
  }
}

/**
 * **单次**紊乱伤害，按调用方指定的失衡覆盖率结算（不含全局异化乘区 —— 与
 * `calcDisorderDamage` 的 `perEventDamage` 同口径，调用方自己乘）。
 *
 * 用途 = 失衡轴模式下的 in/out 拆段：紊乱是**瞬时事件**，只有落在失衡窗内那几次吃满易伤，
 * 轴外那几次不吃（用户 2026-11-29「失衡轴内有异常状态计算，覆盖就是失衡了」）。
 * 拆段必须用同一个 settlement 重算两遍，不能拿池级加权值按比例缩放——失衡易伤是乘区，
 * 加权平均会漏掉 `max()` 与 Always 通道的非线性（`calcStunMultiplier` 见 helpers 上方）。
 */
export function calcDisorderPerEventDamage(input: {
  element: string
  applierPanel: PanelValues
  triggerPanel: PanelValues
  remainingTime: number
  /** 轴内 / 轴外重算必须复用池内 profile，禁止候选回退旧 floor。 */
  remainingTickMultiplier?: number
  stunned: boolean | number
  config: DamageCalcConfig
}): number {
  return calcDisorderEventSettlement(
    input.element, input.applierPanel, input.triggerPanel, input.remainingTime,
    { ...input.config, stunned: input.stunned }, input.remainingTickMultiplier,
  ).damage
}

export interface PolarDisorderDamageInput {
  /** 被极性紊乱引用的当前异常元素 */
  element: string
  /** 当前异常的主施加者：提供攻击、精通、增伤与防御区 */
  applierPanel: PanelValues
  /** 极性紊乱触发者：提供紊乱增伤、紊乱暴击、抗性与失衡结算区，以及额外精通附伤 */
  triggerPanel: PanelValues
  /** 当前异常在触发时的剩余秒数 */
  remainingTime: number
  /** 原本紊乱效果的伤害比例（1 = 100%） */
  pulseRatio: number
  /** 额外附伤 = 触发者异常精通 × apPctBonus% */
  apPctBonus?: number
  /** 额外精通附伤的元素；缺省跟当前异常元素 */
  apBonusElement?: string
  config: DamageCalcConfig
}

/**
 * 极性紊乱单次伤害。它与普通紊乱共用完整结算公式，但不读取普通紊乱的次数或均伤；
 * 额外精通附伤按原文不乘 pulseRatio，并与基底只应用一次 globalAnomalyMultiplier。
 *
 * @fact engine:polar_disorder/伤害 口径: 独立伤害 = 当前异常完整紊乱公式×pulseRatio + 触发者精通附伤；不读普通紊乱次数或均伤，附伤不乘 pulseRatio，全局异化只乘一次 | 据 gachabase原文 + B11对账交接@2026-11-24 | 验 src/core/__tests__/polarDisorderDamage.test.ts + src/mechanics/__tests__/kafka.test.ts | 锚 src/core/anomalyPool/helpers.ts#calcPolarDisorderDamage | 信 高
 * ⟳复核: 极性紊乱是否产紊乱事件需月城柳落地样本；现有B11数据不能回答，不能用Vortex顶替 | 到期 2027-05-31
 */
export function calcPolarDisorderDamage(input: PolarDisorderDamageInput) {
  const { element, applierPanel, triggerPanel, remainingTime, config } = input
  const settled = calcDisorderEventSettlement(element, applierPanel, triggerPanel, remainingTime, config)
  const globalMultiplier = config.globalAnomalyMultiplier
  const pulseRatio = Math.max(0, input.pulseRatio)
  const baseDamage = settled.damage * pulseRatio * globalMultiplier
  const apPctBonus = Math.max(0, input.apPctBonus ?? 0)
  let apBonusDamage = 0
  if (apPctBonus > 0) {
    const apElement = input.apBonusElement ?? element
    const apMass = calcAnomalyMass(
      triggerPanel,
      apPctBonus * 100 / Math.max(1, triggerPanel.atk),
      apElement,
      config.enemyDefense,
      config.enemyDefReduction,
      true,
    )
    const apSettlement = calcDisorderSettlement(
      triggerPanel,
      apElement,
      config.enemyResistances,
      config.enemyResReduction,
      config.stunned,
      config.stunMultiplier,
    )
    apBonusDamage = apMass * apSettlement * globalMultiplier
  }
  return {
    damage: baseDamage + apBonusDamage,
    baseDamage,
    apBonusDamage,
    fullDisorderDamage: settled.damage * globalMultiplier,
    disorderMultiplier: settled.disorderMultiplier,
  }
}

// ============ 标准异常伤害（灼烧/感电/侵蚀逐跳，强击/碎冰/风化单次） ============

type StandardAnomalyLabel = '灼烧' | '感电' | '侵蚀' | '强击' | '碎冰' | '风化'

/** 标准异常伤害的名字（按原样元素取，变种不算）；伤害池行与结果页事件共用 */
export const STANDARD_ANOMALY_LABEL: Readonly<Record<string, StandardAnomalyLabel>> = {
  fire: '灼烧', electric: '感电', ether: '侵蚀', physical: '强击', ice: '碎冰', wind: '风化',
}

/**
 * 有逐跳伤害（DoT）的异常。物理（畏缩）、冰（霜寒）、风（风化）没有 DoT，只有状态效果：
 *   - 畏缩：敌人受到失衡值+7.5%，持续10秒
 *   - 霜寒：敌人受到暴击伤害+10%，持续10秒（冰）/ 20秒（烈霜）
 *   - 风化：提升风属性直伤，持续30秒
 */
const DOT_ELEMENTS: ReadonlySet<string> = new Set(['fire', 'electric', 'ether'])

/**
 * DoT 的每跳倍率与跳数：跳数 = 默认持续时间 / 跳间隔 + 延长秒数按跳四舍五入（灼烧 10 s / 0.5 s = 20 跳）。
 * 不是 DoT 的元素返回 undefined（取 ANOMALY_SINGLE_HIT_MULTIPLIER 单次倍率）；元素按原样匹配，变种不算。
 */
export function standardDot(element: string, durationBonusSeconds: number): { tickMultiplier: number; ticks: number } | undefined {
  if (!DOT_ELEMENTS.has(element)) return undefined
  const { tickMultiplier, tickInterval } = ANOMALY_TICK[element]
  return { tickMultiplier, ticks: ANOMALY_DURATION[element] / tickInterval + Math.round(durationBonusSeconds / tickInterval) }
}

/**
 * **DoT 实际跳数**（扣除开局空窗浪费的那几跳）。
 *
 * 用户口径（2026-11-29）：
 * > 「在紊乱队中计算紊乱的结余 t 和 dot 的 t 通常是总异常时间，
 * >   但此处就需要减去第一次这个首次进入时间和尾部浪费时间（不知道咋建模，大概是丢 0-10s 的 dot）」
 *
 * 与 `disorderRemainingTime` 配对使用：同一段空窗，紊乱侧扣 T、DoT 侧扣跳数，
 * 两处都减**同一份** `openingGapSeconds`（不是各扣一次整段——空窗是整场一次的开销，
 * 分摊到「每一次异常实例」上；这里按趟数摊，请调用方传该元素的总实例数）。
 *
 * 取整方式与 `standardDot` 一致：`Math.round(gap / tickInterval)`（半个 tick 就算一跳的浪费，
 * 因为玩家感受到的是「这段时间没在烧」而不是「少个零头」）。
 * 结果钳到 `[0, 原始跳数]` —— 空窗再大也不会把 DoT 扣成负数。
 *
 * 有风属性时恒不扣（与 `calcCoverage` / `disorderRemainingTime` 的同一条门控）。
 */
export function dotTicksAfterOpeningGap(
  element: string,
  baseTicks: number,
  instances: number,
  openingGapSeconds: number,
  hasWindChar: boolean,
): number {
  const gap = hasWindChar ? 0 : Math.max(0, Number(openingGapSeconds) || 0)
  if (gap <= 0) return baseTicks
  const tick = ANOMALY_TICK[getBaseElement(element)]
  if (!tick) return baseTicks
  const n = Math.max(1, Math.floor(instances) || 1)
  const lostPerInstance = Math.round(gap / n / tick.tickInterval)
  return Math.max(0, baseTicks - lostPerInstance)
}

/**
 * 异常「单次/单跳」倍率（%）：异放/单次结算类事件的基底倍率。
 * DoT 类取单跳倍率，单次类（强击/碎冰/风化）取单次倍率。
 * 与「原属性异常伤害 × 初始比例」口径对齐：例如风 1250%×1.4%=17.5%、火 50%×35.7%=17.85%，
 * 各元素 × 初始比例 ≈ 17.5%，再乘掌控/10 转模（用户确认口径）。
 */
export const ANOMALY_SINGLE_HIT_MULTIPLIER: Record<string, number> = {
  fire: ANOMALY_TICK.fire.tickMultiplier,               // 50
  electric: ANOMALY_TICK.electric.tickMultiplier,       // 125
  ether: ANOMALY_TICK.ether.tickMultiplier,             // 62.5
  physical: 713,                                        // 强击 713% 单次
  ice: 500,                                             // 碎冰 500% 单次
  wind: 1250,                                           // 风化 1250% 单次
}

// ============ 积蓄池主计算（修改） ============

/**
 * 积蓄池主计算
 *
 * 计算流程：
 * 1. 按元素分组累积积蓄值
 * 2. 通过累积阈值比较计算各元素触发次数
 * 3. 计算紊乱次数（无风属性时）
 * 4. 计算异常覆盖率
 * 5. 计算紊乱伤害（无风属性时）或乱流伤害（有风属性时）
 * 6. 计算喧响奖励
 */

/**
 * CC-69：风蚀状态机气旋风异放事件（微域 / 风蚀替换广域）的 id 前缀——单一事实源。
 * 产出：`core/anomalyPool.ts` 两条 `anomalyEvents`；消费：`damagePoolAnomaly.ts` 风异放拆轴内外（原写死子串）。
 * ⚠ 值不能改：事件 id 进入伤害池行 id（`pool-release-<id>[-in|-out]`），测试与 perf 语料按它匹配。
 */
export const CORROSION_CYCLONE_RELEASE_ID_PREFIX = 'velina-corrosion'

/** 是否为风蚀气旋风异放事件（CC-69） */
export function isCorrosionCycloneRelease(event: { type: string; id: string }): boolean {
  return event.type === 'release' && event.id.includes(CORROSION_CYCLONE_RELEASE_ID_PREFIX)
}

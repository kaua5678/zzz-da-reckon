/**
 * 配置 Store - 3人队伍配置 + 全局Buff + 敌人配置
 */
import { clampRatio } from '@/utils/finiteClamp'
import { canonicalizeAxis } from '@/utils/axisOrder'
import { defineStore } from 'pinia'
import { ref, computed, watch, type UnwrapRef } from 'vue'
import type {
  Agent, WEngine, DriveDiscConfig, SkillDamageTarget, TeammateBuff, TeammateBuffGroup,
} from '@/types/catalog'
import type { SourcePanelsByOwner } from '@/core/buff'
import type { SourcePanelsBySlot } from '@/core/sourcePanels'
import { computeDefaultSubStatAllocation, getTemplate, normalizeSubstatAllocation, resolveSubstatBudget, SUBSTAT_BUDGET_SETTINGS } from '@/core/substatOptimizer'
import { effectiveBattleTime } from '@/core/effectiveTime'
import { useCatalogStore } from './catalog'
import { signatureWEngineOf } from '@/composables/signatureWEngine'
import { AUTO_AXIS_PRESET_HINTS, getAgentMechanic, getRegisteredMechanicSettings, resolveMechanicSettingMap } from '@/mechanics'
import { getAgentSpec } from '@/specs/registry'
import { evalAdditionalAbility } from '@/specs/teamCondition'
import { interactionBaselineFor } from '@/mechanics/interactionBaseline'
import { effectivePotentialLevelOf } from '@/data/potentialLevel'
import { TRAINING_DUMMY_VALUES, zeroResistances } from '@/data/trainingDummy'
import { BALANCED_FAST_APPROXIMATION_SETTING } from '@/data/resourceDefaults'
// CC-478（r658）：交互基准纯函数簇（getInteractionDefaults / roleInteractionBaseline / interactionBaselineFor / hasCustomInteractionDefaults）
// 下沉到 mechanics/interactionBaseline.ts——它们只读角色模块声明，不碰 pinia；原先住在 store 里让引擎（composables/resourceCalc）
// 一引用就打破 CC-245/246 分层锁（aa0fe35c 实测）。此处 re-export 保持既有导入路径与 CC-255「单一来源」不变。
export { getInteractionDefaults, hasCustomInteractionDefaults, interactionBaselineFor } from '@/mechanics/interactionBaseline'
import { autoStunAxisPresetOf, prefillPresetGuarantee } from '@/data/stunAxisPresets'
import { evalAdditionalAbilityBuffGates, teammateBuffGateBlocks } from '@/mechanics/additionalAbilityGates'
import type { MechanicTeamMember } from '@/mechanics/types'
import type { AppliedBossPreset, BossParryTotals, BossPresetDefaults, PhaseBuffEffect } from '@/types/bossPreset'
import { counterAssistOf } from '@/data/counterAssists'
import { localized } from '@/utils/format'
import { elementStatKey } from '@/utils/elementStatKeys'
import type { StandardEnemyDebuffElement } from '@/utils/damageElements'
import type { ResistanceTable } from '@/utils/enemyDebuffStats'
import {
  discEffectCoverageOf,
  mechanicSettingOf,
  teammateBuffCoverageOf,
  teammateBuffEnabledOf,
} from './selectionReads'
import { teamKeyOf, teamLabelOf, type AgentPanelMemory } from '@/composables/memoryFile'
import { useMemoryStore, type ConfigMemoryPort } from './memory'
import type { BanyueObservedReplay, JufufuObservedTigerRoarTiming, ResourceUtilizationRule, TimeWeightMode } from '@/types/resource'

// ========== 类型定义 ==========

/** 单个角色的完整配置 */
export interface CharacterConfig {
  slot: number       // 0, 1, 2
  agentId: string
  cinemaLevel: number  // 影画/命座 0-6
  potentialLevel?: number  // 潜能觉醒等级 1-6（缺省 6 = 满级；潜能效果见各模块按档位取值）
  /** 潜能开关（2026-11-01 用户口径）：缺省 true = 有潜能；false = 潜能整条不生效（等价潜能 I）。只有声明支持的角色在 UI 露出开关，见 potentialLevel.ts#effectivePotentialLevelOf */
  potentialEnabled?: boolean
  wEngineId: string
  wEngineModLevel: number  // 精修/精炼 1-5
  driveDisc: DriveDiscConfig
  parryCount: number       // 弹刀次数（per-character）
  dodgeCounterCount: number  // 闪避反击次数（per-character）
  blockCount: number        // 金身格挡/不动如山招架次数（per-character，般岳嗔火来源）
  perfectBlockCount?: number // 强特完美格挡次数（per-character，佩洛伊斯日珥回复来源，主页交互栏填写）
  assaultOrderCount?: number // 特殊技：强袭训令次数（per-character，佩洛伊斯，主页交互栏填写）
  dualCounterCount?: number  // 双反次数（per-character，般岳专属：完美闪避+金身弹刀组合，+10嗔火/次；缺省 0）
  tauntCancelCount?: number
  /** 卡芙卡（1651）[掣电]触发次数：敌人处于属性异常时发动攻击的次数（局内手动填，默认空=0；每敌 10s 一次上限） */
  thunderTriggerCount?: number  // 掣电触发次数（per-character，卡芙卡：敌人处于属性异常状态时发动攻击的次数；缺省 0 = 不产行）
  kafkaAriaSharePercent?: number  // 卡芙卡强特形态：咏叹（积蓄形态）占比 %，其余为宣叙（出伤形态）；缺省 0

  claretBurialInterruptCount?: number  // 克拉蕾·葬血强袭打断次数
  autoEvadeCount?: number  // 自动闪避触发次数（a4 起手瞬间 / 前三段受击 ⇒ 打断该轮 a4 自动发动烈旋；默认 0）（per-character：在 2.317s 三连横斩打到一半时打断——时间与伤害/失衡/喧响减半，但 3 次毁伤照常全触发；每次省 1.1585s 还给平A）
  yixuanInk2Count?: number  // 仪玄·2连墨痕化形次数（#1+#3，40闪能/次；主页交互栏填写）
  promiaNiyingCount?: number  // 普罗米娅·处刑式·匿影次数（强特变体，耗强特能量；每次+10寒蚀并解锁重霜；交互栏填写，用户自控能量预算）
  yixuanInk3Count?: number  // 仪玄·3连墨痕化形次数（#1+#3+#4，60闪能/次；≤0=自动=剩余闪能全打3连，≥1 手填）
  yixuanPerfectBlockCount?: number  // 仪玄·完美格挡次数（#2 赠送 + 回10闪能/次；≤0=自动=弹刀次数全完美，≥1 手填）
  yixuanExtremeAssistCount?: number  // 仪玄·极限支援换场次数（落雷 225% 贯穿力 + 5闪能/次；缺省 -1 = 自动取队友弹刀和上限）
  chainCountPerStun: number  // 每次失衡的连携次数（per-character；setAgent 预填 ASSIST_ACTION_BASELINE.chainPerStun = 1，CC-264）
  /** 实测复刻按 actionInstances 顺序得到的逐 Chain 触发前状态。 */
  chainEventStates?: readonly string[]
  /** 实测复刻逐次序列的总次数覆盖；仅由 replay 证据注入。 */
  chainCountTotalOverride?: number
  basicAttackTimeWeight: number // 平A时间分配权重（0=不分配平A时间）
  /** 实测非平 A 招式总 rowCalls；缺省保持预测模拟。 */
  observedMoveCounts?: Readonly<Record<string, number>>
  /** 实测招式落在失衡窗内的 rowCalls；外窗由总观测数减出，缺省保持时间覆盖估算。 */
  observedMoveInStunCounts?: Readonly<Record<string, number>>
  banyueReplay?: BanyueObservedReplay
  jufufuObservedTigerRoarTiming?: JufufuObservedTigerRoarTiming
  /** replay 提供的各技能类型实际总等级（含 C3/C5）；缺省保持 catalog Lv12 + 命座推导。 */
  skillLevelsByType?: Readonly<Record<string, number>>
}

/** 全局 Buff 行（用户自由添加） */
/**
 * 失衡轴状态三件套：固定轴 / 条件轴方案 / 总开关。
 * 快照、恢复、应用轴预设一律走 store 的 `getAxisState` / `setAxisState` / `applyStunAxisPreset`
 * （arena-D 第 368 轮；修前 configSnapshot、teamCompare、difficultyLadder、StunAxisPage 各自 splice，
 * 「方案与固定轴互斥」的规则在 teamCompare 与 StunAxisPage 各写一份，快照字段靠 `unknown[]` + `as never[]` 绕类型）。
 */
export interface StunAxisState {
  stunAxes: import('@/types/resource').StunAxis[]
  stunAxisPlans: import('@/types/resource').StunAxisPlan[]
  useStunAxis: boolean
}

export interface GlobalBuffRow {
  id: string
  name: string       // 名称，如"危局buff"、"boss"、"角色被动"
  stat: string       // 属性，如"atkPct"、"critRate"、"dmgBonus"
  value: number      // 数值
  enabled: boolean
  targetSkillType?: SkillDamageTarget
  /** CC-341：危局 buff 牌条件（特性限定 / 特性人数分档；应用 Boss / 当期牌写入时随行带上，见 `utils/phaseBuff#phaseBuffRows`）。
   *  管线按**当前队伍**解析（`resolvePhaseBuffValue`）：不成立的行不生效、人数分档取生效档的值；用户手动添加的行没有此字段。 */
  cond?: PhaseBuffEffect['cond']
}

/** 单个资源利用率覆盖：按角色 + actionId/eventId 作用于最终执行计划 */
export type ResourceUtilizationOverride = ResourceUtilizationRule

/** 敌人配置 */
export interface EnemyConfig {
  hp: number
  stunValue: number      // 失衡值
  stunTime: number       // 失衡时间(s)
  stunVuln: number       // 失衡易伤倍率
  defense: number        // 怪物防御
  level: number          // 怪物等级
  anomalyCoeff: number   // 异常条系数
  bossAnomalyCoeff: number  // 危局异常系数
  bossStunGift: number   // boss赠送失衡
  shieldCount: number    // 秽盾数量
  energyShield: number   // 能量盾数量
  invincibleTime: number   // boss无敌时间（仅用于 DoT 扣减）
  battleTime: number       // 总战斗时间（秒，默认180）
  stunCountLock: number    // 锁定失衡次数（-1 = 正常收敛；命座对比固定场景用）
  /**
   * 冻结失衡状态时钉住的末窗截短 δ（秒，缺省 undefined = 不钉）。
   * 与 stunCountLock 配套：次数相同但 cont 不同时，靠它把易伤覆盖率一起冻住。
   * 只由分析器（副词条评分）在**场景内**临时设置，跑完还原；不是用户配置项。
   */
  stunClipLock?: number
  /** 敌方体型：影响体型相关招式倍率（如艾莲霜锋剑气 0/3/6 段） */
  bodySize: 'small' | 'medium' | 'large'
  /** 伤害抗性：用于直伤、异常伤害、紊乱/乱流结算 */
  damageResistances: ResistanceTable
  /** 失衡抗性：用于失衡值计算 */
  stunResistances: ResistanceTable
  /** 积蓄抗性：用于异常积蓄值计算 */
  anomalyResistances: ResistanceTable
  /**
   * 当前敌人弱点（中文，与 Boss 预设 phase.weakness 同口径）。
   * 缺省或空 = 未声明，音擎 attributeCounter 不拦截。
   * setEnemy 是合并写入，切 Boss 时必须显式覆盖，否则上一个弱点会粘住。
   */
  weakness?: string[]
}

// ========== 默认配置 ==========

function defaultDriveDisc(element: string): DriveDiscConfig {
  return {
    fourPieceSetId: '',
    twoPieceSetId: '',
    thirdTwoPieceSetId: '',   // 2+2+2 开关（用户 2026-10-29）；空 = 4+2
    mainStats: {
      4: 'atkPct',
      5: elementStatKey('dmg', element) ?? 'atkPct', // CC-225：旧 `${element}Dmg` || 'atkPct' 的回落是死代码（模板串恒真）
      6: 'critRate',
    },
    subStatAllocation: {},
  }
}

// @fact engine:平A权重阶梯 口径: 不设职业统一阶梯（强攻/异常/击破默认同为1）——用户裁决「不同情况不同权重，不能一概而论」，抬权重归角色级滑块/预设 | 据 用户@2026-09-04·复核@2026-09-08·复核@2026-09-25·复核@2026-09-27·复核@2026-09-30 | 锚 src/stores/config.ts#defaultBasicAttackTimeWeight | 信 确认
function defaultBasicAttackTimeWeight(agent?: Agent | null): number {
  if (!agent) return 1
  // CC-64：角色级默认值经模块声明 defaultBasicAttackTimeWeight（现：蕾米埃尔 / 薇薇安 = 0）
  const declared = getAgentMechanic(agent.id)?.defaultBasicAttackTimeWeight
  if (declared !== undefined) return declared
  if (agent.specialty === 'support' || agent.specialty === 'defense') return 0
  return 1
}

/**
 * 新建队伍 / 新角色的起点 = **全 01**（影画 0 + 精炼 1），潜能满档 6。
 *
 * 用户 2026-11-10：「我们预设队伍配置后影画应该是全01而不是现在的全65」「潜能默认满倒是可以」
 * 「改成01吧」。修前是 6 命 5 精（2026 年早期「计算器默认满配」的口径，见
 * `docs/mcp-r5-spec-impl-reconciliation.md` §默认值 —— 该条已被本裁决取代）。
 * 现在两条入口一致：新建队伍 = 01，选预设 = 01（`teamCompare#applyTeamPresetConfig`），
 * 要更高档位走「预设金数」弹窗 / 逐槽锁定，不再有一个隐含的满配起点。
 */
function defaultCharacter(slot: number, agentId: string, element: string): CharacterConfig {
  return {
    slot,
    agentId,
    cinemaLevel: 0,
    potentialLevel: 6,
    potentialEnabled: true,
    wEngineId: '',
    wEngineModLevel: 1,
    driveDisc: defaultDriveDisc(element),
    parryCount: 0,
    dodgeCounterCount: 0,
    blockCount: 0,
    perfectBlockCount: 0,
    assaultOrderCount: 0,
    dualCounterCount: 0,
    tauntCancelCount: 0,
    thunderTriggerCount: 0,
    kafkaAriaSharePercent: 0,
    claretBurialInterruptCount: 0,
    yixuanInk2Count: 0,
    promiaNiyingCount: 0,
    yixuanInk3Count: 0, // ≤0 = 自动：剩余闪能全部轴外打 3 连墨痕化形（60/次）；≥1 手填
    yixuanPerfectBlockCount: 0, // ≤0 = 自动：全完美格挡 = 弹刀次数（+10 闪能/次）；≥1 手填
    yixuanExtremeAssistCount: -1,
    chainCountPerStun: 0,
    basicAttackTimeWeight: 1,
  }
}


/**
 * 角色「动作次数」类字段的上下界表（单一事实源，2026-09-11）。
 *
 * 为什么集中：这些字段此前各有 4 行逐字复制的 setter（`const char = team.value[slot]; if (char)
 * char.x = Math.max(a, Math.min(b, count))`），16 份只有「字段名 + 上下界」不同（99 / 999 / 3 / -1
 * 四档）。代价有二：①改 clamp 语义要改 16 处；②每录一个带动作次数的角色就再抄一份样板。
 * （其余 setter 属别的语义族——等级 0..6/1..6/1..5、字符串 id、驱动盘——**不并入本表**。）
 *
 * 口径（逐字段与原 setter 逐位一致，改一个数字就是数值回归）：
 * - 常规计数 `0..99`；`assaultOrderCount` / `perfectBlockCount` `0..999`（强袭训令/完美格挡可上百）；
 * - `chainCountPerStun` `0..3`（每次失衡最多 3 连携）；
 * - `yixuanExtremeAssistCount` `-1..99`（**-1 = 自动**取队友弹刀和上限，模块哨兵口径）。
 */
export const ACTION_COUNT_BOUNDS = {
  parryCount: { min: 0, max: 99 },
  dodgeCounterCount: { min: 0, max: 99 },
  blockCount: { min: 0, max: 99 },
  dualCounterCount: { min: 0, max: 99 },
  chainCountPerStun: { min: 0, max: 3 },
  basicAttackTimeWeight: { min: 0, max: 99 },
  assaultOrderCount: { min: 0, max: 999 },
  perfectBlockCount: { min: 0, max: 999 },
  yixuanInk2Count: { min: 0, max: 99 },
  yixuanInk3Count: { min: 0, max: 99 },
  yixuanPerfectBlockCount: { min: 0, max: 99 },
  yixuanExtremeAssistCount: { min: -1, max: 99 },
  promiaNiyingCount: { min: 0, max: 99 },
  tauntCancelCount: { min: 0, max: 99 },
  /** 掣电触发次数：180s 内每敌最多 ~18 次（10s CD），上限 99 留余量 */
  thunderTriggerCount: { min: 0, max: 99 },
  /** 咏叹（积蓄形态）占比 %：0 = 全部宣叙（出伤形态） */
  kafkaAriaSharePercent: { min: 0, max: 100 },

  claretBurialInterruptCount: { min: 0, max: 99 },
  autoEvadeCount: { min: 0, max: 99 },
} as const satisfies Record<string, { min: number; max: number }>

export type ActionCountField = keyof typeof ACTION_COUNT_BOUNDS

/** 按字段上下界钳制动作次数（纯函数，供 store 与测试共用；越界输入一律收敛到界内） */
export function clampActionCount(field: ActionCountField, count: number): number {
  const { min, max } = ACTION_COUNT_BOUNDS[field]
  return Math.max(min, Math.min(max, count))
}

/**
 * 正反馈 refund 模块不吃通用交互基准（用户口径 2026-09-04「接线」）：伊德海莉是蓄力→极寒重碾
 * 循环 carry，弹刀/闪反归击破位，给她通用弹刀6/闪反10 会失真。refund 反馈本身已由
 * resolveExSpecialCount 连续松弛修复（种子无关），此排除是玩法口径而非确定性补丁。
 * CC-65b：名单下沉为角色模块声明 `noGenericInteraction`（yidhari.ts），见 interactionBaselineFor。
 */


/**
 * **连携基准**（CC-264 单一来源；setAgent 预填、轻量装配 teamTimelineStore、部署 runArchiveDeploy 共用）。
 *
 * @fact engine:连携基准 口径: 连携次数默认 1 但支援/防护为 0——「辅助的连携次数也该是 0」（辅助上场的连携位应让给主C/击破）；修前 1 是 2026-08-30 的部署口径，支援/防护归零是 2026-10-18 起 | 据 用户@2026-10-18「快支全角色都默认0，改一下。辅助的连携次数也该是0」·复核@2026-10-18·复核@2026-10-26（快支字段连同本常量那一臂已整体删除） | 验 src/composables/__tests__/presetLoopActionCounts.test.ts | 锚 src/stores/config.ts#ASSIST_ACTION_BASELINE | 信 确认
 * ⟳复核: 官方若给连携新的基础供给口径（如新角色自带连携位）→ 重核本基准与 `chainBaselineFor` 的职业轴 | 到期 2027-03-31
 *
 * 为什么仍要「setAgent 预填」而不是「继承用户值」：散点 / 难度曲线 / 定位对比对 auto 预设若继承用户
 * store 里的隐藏值（新用户 = defaultCharacter 0/0），同一支队在不同页面口径不同（CC-264 的原始动机）。
 * 回退：setAgent 删那行赋值即回到「继承用户值」。
 *
 * ⚠ 2026-10-26：本常量原有的 `quickAssist: 0` 一臂随 `CharacterOperationConfig.quickAssistCount` 整体删除
 * （用户裁决「手动快支全都删了，这机制过时了」）——快支不再是可填的交互次数，没有「默认几次」可言。
 */
export const ASSIST_ACTION_BASELINE = { chainPerStun: 1 } as const

/**
 * 连携基准按职业取（ASSIST_ACTION_BASELINE.chainPerStun 的「支援 / 防护 = 0」臂）：
 * 辅助上场打的连携 = 抢主C 的连携位，模型里应归零（用户 2026-10-18）。
 * 与 `roleInteractionBaseline` 同一条职业轴（support / defense），故写在一起。
 */
export function chainBaselineFor(specialty: string | undefined): number {
  return specialty === 'support' || specialty === 'defense' ? 0 : ASSIST_ACTION_BASELINE.chainPerStun
}


/** 推荐主词条 prop name → catalog statId 映射（含中文别名）。
 *  探针（panelProbe.test.ts）与配装推荐应用共用，导出防两处漂移。 */
/** 合轴率覆盖整表快照（CC-388）：不透明值，只经 getComboAlignState / setComboAlignState 存取 */
export type ComboAlignState = Readonly<Record<string, Readonly<Record<string, number>>>>

export const REC_MAIN_STAT_MAP: Record<string, string> = {
  'ATK': 'atkPct',
  'HP': 'hpPct',
  'DEF': 'defPct',
  'CRIT Rate': 'critRate',
  'CRIT DMG': 'critDmg',
  'PEN Ratio': 'penRatio',
  'Impact': 'impact',
  'Anomaly Proficiency': 'anomalyProficiency',
  'Anomaly Mastery': 'anomalyMastery',
  'Energy Regen': 'energyRegen',
  'Physical DMG Bonus': 'physicalDmg',
  'Fire DMG Bonus': 'fireDmg',
  'Ice DMG Bonus': 'iceDmg',
  'Electric DMG Bonus': 'electricDmg',
  'Ether DMG Bonus': 'etherDmg',
  'Wind DMG Bonus': 'windDmg',
  // 中文别名（build-recommendations 的 name 可能是中文）
  '攻击力': 'atkPct',
  '生命值': 'hpPct',
  '防御力': 'defPct',
  '暴击率': 'critRate',
  '暴击伤害': 'critDmg',
  '穿透率': 'penRatio',
  '冲击力': 'impact',
  '异常精通': 'anomalyProficiency',
  '异常掌控': 'anomalyMastery',
  '能量自动回复': 'energyRegen',
  '物理伤害加成': 'physicalDmg',
  '火属性伤害加成': 'fireDmg',
  '冰属性伤害加成': 'iceDmg',
  '电属性伤害加成': 'electricDmg',
  '以太伤害加成': 'etherDmg',
  '风属性伤害加成': 'windDmg',
}

/**
 * 默认敌人 = 「自由训练模式（Free Training Mode）」木桩。
 *
 * 用户口径（2026-10-26，附图「Free Training Mode」数值表）：「没事，只是说目前的默认填写…你用这个默认值」。
 * 木桩 = 情报商数据里 Dead End Butcher 的改版：**血量极高、点数曲线线性、无抗性无弱点、无关卡 buff、无 Boss buff**
 * ⇒ 它是**中性测试场**（算力/手法对比的干净基线），所以默认配置的敌人也应该是它，而不是某个具体危局 Boss
 * （旧默认 205970837 血 / 15486 失衡 / 危局系数 1.1 是某期危局 Boss 的残留）。
 *
 * 逐项来源（截图列名 → 本仓字段）：
 * - Total HP 3,347,325,000 → `hp`（= 111,577,500 × 30 管，与截图 HP per Bar 自洽）
 * - Daze 17,582.7 → `stunValue`（失衡阈值）
 * - Stun Duration 12s → `stunTime`；Stun DMG Multiplier 150% → `stunVuln = 1.5`
 * - DEF 952.8 → `defense`
 * - Resistances / Weaknesses = None → 三张抗性表全 0、`weakness: []`
 * - Base Buildup 3,750 → `anomalyCoeff = 1.25`（= 3750 / 3000，3000 是 `core/anomalyPool/helpers#BUILDUP_CAP_TABLE`
 *   的冰火电以太起始值；引擎口径 = 基础 × anomalyCoeff × bossAnomalyCoeff）
 * - `bossAnomalyCoeff = 1`（木桩不属于危局，没有 +10% 那条；旧默认的 1.1 是危局 Boss 的 `attribute_infliction`）
 * - 无关卡/Boss buff ⇒ `bossStunGift = 0`、`shieldCount = 0`（旧默认 1 是秽盾 Boss 的）、`energyShield = 0`
 *
 * **交叉验证**（截图三条独立数字对上同一套表 ⇒ 说明本仓的收支两条特殊规则是对的，不是巧合）：
 * Base Physical Buildup 4,500 = 3,750 × 1.2（物理恒定 +20%）、Base Wind Buildup 1,875 = 3,750 × 0.5（风首管 50%）。
 *
 * **未入默认值的截图项**：Chain Attack Count = 3 —— 引擎没有敌人侧的连携次数字段（连携按角色侧
 * `chainCountPerStun` 计，见 `ASSIST_ACTION_BASELINE`）；三人全攻队默认正好 3 次/失衡，与截图一致。
 *
 * @fact engine:默认敌人 口径: 默认 EnemyConfig = 「自由训练模式」木桩（Dead End Butcher 改版）：hp 3347325000 / stunValue 17582.7 / stunTime 12 / stunVuln 1.5 / defense 952.8 / anomalyCoeff 1.25 / bossAnomalyCoeff 1 / 三张抗性全 0 / 无弱点 / 无秽盾能量盾；它是中性测试场，不携带任何时刻的危局环境（危局 buff 也默认清空） | 据 用户@2026-10-26 附图「Free Training Mode」数值表（Total HP 3347325000 / Daze 17582.7 / DEF 952.8 / Base Buildup 3750 / 无抗性无弱点）·复核@2026-12-02 | 验 src/stores/__tests__/trainingDummyDefault.test.ts | 锚 src/stores/config.ts#defaultEnemy + src/stores/config.ts#defaultGlobalBuffs | 信 确认
 * ⟳复核: 游戏出新木桩/训练场或用户给出新数值表时，逐项重核木桩九项与被清空的默认 Buff | 到期 2027-04-30
 */
function defaultEnemy(): EnemyConfig {
  // 九项数值的单一事实源 = data/trainingDummy（同一组数字也喂分析页「怪物」下拉里的木桩项）。
  const d = TRAINING_DUMMY_VALUES
  return {
    hp: d.hp,
    stunValue: d.stunValue,
    stunTime: d.stunTime,
    stunCountLock: -1,
    stunVuln: d.stunVuln,
    defense: d.defense,
    level: d.level,
    anomalyCoeff: d.anomalyCoeff,
    bossAnomalyCoeff: d.bossAnomalyCoeff,
    bossStunGift: 0,
    shieldCount: 0,
    energyShield: 0,
    invincibleTime: 0,
    battleTime: d.battleTime,
    bodySize: d.bodySize,
    damageResistances: zeroResistances(),
    stunResistances: zeroResistances(),
    anomalyResistances: zeroResistances(),
    weakness: [],
  }
}

/**
 * 默认全局 Buff = **空**（用户 2026-10-26：「还有这个buff该清空」）。
 *
 * 旧默认是两条「危局buff」（攻击% 20 + 增伤 15）+ 一条禁用行的「boss增伤」——那是**某期危局的环境**，
 * 与木桩默认敌人组合起来 = 「中性木桩 + 凭空 20%/15% 增伤」，任何一次「不选 Boss 直接算」都多算了一期环境。
 * 危局环境现在有明确入口（属性配置页「危局环境 Buff」卡，选牌即写入 `period-buff:` 行），
 * 所以默认不该预置任何环境行。
 *
 * 改回默认不再需要手删：属性配置页该卡点「不用」会清掉 `period-buff:` 行；手填行仍可自由增删。
 */
function defaultGlobalBuffs(): GlobalBuffRow[] {
  return []
}

// ========== 推荐配装的队友面板输入端口（2026-10-29） ==========

/**
 * 「推荐配装」百暴基线的队友面板输入。
 *
 * 背景：推荐配装的副词条默认档按「百暴缺口」填暴击，缺口必须按**真实面板**算。修前它只补角色自身面板
 * （`teammateBuffs: []`）：实测般岳 + 本（1121「拥有守卫护盾时暴击率 +16%」）推荐分配的面板是
 * **113.8%**（溢出 13.8%，6 步暴击全白扔），用户 2026-10-29 口径「推荐配装接一下队友暴击……接了更真实。
 * 不然给别人溢出了别人看着也奇怪」。
 *
 * 为什么是端口而不是直接调用：那 5 步解析（来源上下文 → 在队模块来源修正 → 全局 Buff 并入 →
 * 额外能力门控 + 接收槽过滤 → 覆盖率表）住在 `composables/resourceCalc/panelPhases.ts#resolveSlotPanelBuffInputs`，
 * 而 store 不反向依赖编排层 ⇒ 由编排层在启动时**注册**解析器（形态同 `logicEditor/fusion#setActiveRowFusionRules`，
 * 安装点见 `composables/teamAwareRecommendation.ts#installTeamAwareBuildRecommendation`）。
 * 未注册 = 保持旧口径（推荐配装与队友无关，只补角色自身面板），行为逐位不变——单测直调 store 时走这条。
 */
export interface RecommendationTeamPanelInputs {
  teammateBuffs: TeammateBuff[]
  sourcePanelsByOwner: SourcePanelsByOwner
  effectCoverageMap: Map<string, number>
  /** 槽位键控的源面板（`panelHooks.sourcePanels`；与伤害管线同一份表） */
  sourcePanels?: SourcePanelsBySlot
}

let recommendationTeamPanelResolver: ((slot: number) => RecommendationTeamPanelInputs | undefined) | null = null

/** 注册 / 清除解析器（唯一写入方 = 编排层安装函数；传 null 恢复旧口径，测试用） */
export function setRecommendationTeamPanelResolver(
  resolver: ((slot: number) => RecommendationTeamPanelInputs | undefined) | null,
): void {
  recommendationTeamPanelResolver = resolver
}

// ========== Store ==========

// ========== 队友 buff 启用状态：纯派生（模块级，可独立单测）==========
// 2026-09-12 评审 #9：原内联在 store 方法里；因顶格书写而看似模块级，实际在 defineStore
// 回调内（`export` 会报 TS1184）。抽到模块级后可用合成输入直接单测边界。

/** 从 buff source 名称解析所需的影画等级
 *  "核心被动" → 0, "额外能力" → 0, "强化特殊技" → 0
 *  "影画一" → 1, "影画二" → 2, "影画三" → 3, "影画四" → 4, "影画五" → 5, "影画六" → 6
 *  解析失败默认 0（总是启用）——所以「影画2」这类阿拉伯数字写法会被当成无影画要求；
 *  additionalGate.test.ts 的 CC-311 不变量锁保证数据里凡含「影画」的标签都解析出 1..6。
 */
export function parseCinemaRequirement(sourceLabel: string): number {
  const cnNums: Record<string, number> = {
    '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6,
  }
  const match = sourceLabel.match(/影画([一二三四五六])/)
  if (match) return cnNums[match[1]] ?? 0
  // 核心被动/额外能力/强化特殊技 等不需要影画
  return 0
}

/**
 * 队友 buff 启用状态的**纯派生**（2026-09-12 抽自 store 方法 `syncTeammateBuffsFromTeam`，评审 #9）。
 *
 * 为什么抽出来：这段判定（队伍 × 影画等级 × 额外能力激活 × 三个角色特例）此前内联在 store 方法里，
 * 只能靠「建 store + 载 catalog」才测得到；抽成纯函数后可用**合成输入**直接单测边界
 * （不在队 / 影画不足 / 额外能力未激活 / 雷米尔分层 / 波可娜 C6 互斥）。
 *
 * 语义与抽取前逐条一致（这是零行为抽取，不是重构）：
 * - 返回顺序 = `groups` 遍历顺序（写入端依赖该顺序决定对象键序，positionCompare 会快照该对象）；
 * - 只回答「**应该**启用吗」——用户手动开关与覆盖率由 store 的选择表持有（见 sync 的合并逻辑）。
 */
/**
 * `deriveTeammateBuffEnabled` 读取的**全部**槽位字段——入参类型与 store 的重同步 watch 源都由它生成。
 * 2026-09-24：watch 源曾手写成 `{agentId, cinemaLevel}`，而派生函数还读潜能/音擎（经额外能力判定），
 * 两边各写一份就会漂。现在新增依赖字段只改这一处，类型与 watch 同时跟上。
 */
const TEAMMATE_BUFF_INPUT_KEYS = ['slot', 'agentId', 'cinemaLevel', 'potentialLevel', 'potentialEnabled', 'wEngineId', 'wEngineModLevel'] as const
type TeammateBuffInput = Pick<CharacterConfig, typeof TEAMMATE_BUFF_INPUT_KEYS[number]>

export function deriveTeammateBuffEnabled(
  team: ReadonlyArray<TeammateBuffInput>,
  groups: readonly TeammateBuffGroup[],
  getAgent: (agentId: string) => Agent | null | undefined,
): Array<{ id: string; enabled: boolean }> {
  // 收集队伍中每个角色的影画等级（键 = agentId = 队友 buff 组 id）
  const teamCinema: Record<string, number> = {}
  const teamAgents = team
    .filter(char => !!char.agentId)
    .map(char => ({ char, agent: getAgent(char.agentId!) }))
    .filter(item => !!item.agent)

  for (const { char } of teamAgents) {
    if (char.agentId) {
      // 队友 buff 组 id = agentId（CC-276：别名字段退役）
      teamCinema[char.agentId] = char.cinemaLevel
    }
  }

  // 构建 MechanicTeamMember[] 用于额外能力条件统一判定
  const mechanicTeam: MechanicTeamMember[] = teamAgents.map(({ char, agent }) => ({
    slot: char.slot,
    agentId: char.agentId,
    agent: agent ?? null,
    cinemaLevel: char.cinemaLevel,
    potentialLevel: effectivePotentialLevelOf(char.potentialLevel, char.potentialEnabled),
    wEngineId: char.wEngineId,
    wEngineModLevel: char.wEngineModLevel,
  }))
  // CC-206：额外能力门控直接调引擎同一个求值函数（含凯撒「有任意队友」、菲欧妮 tier3「异常数≥3」等模块修正）。
  // 此前这里另算一份 aaActiveMap（只看 spec 声明、不经模块修正）⇒ 凯撒有异阵营队友时引擎放行、这里默认不勾；
  // 菲欧妮 tier3 异常数不足时这里默认勾上、引擎丢弃。现在「默认勾不勾」==「引擎认不认」。
  const aaGates = evalAdditionalAbilityBuffGates(mechanicTeam, aid => getAgent(aid) ?? null, groups)
  // CC-64b / CC-207：模块钩子 teammateBuffGate（蕾米埃尔档位、波可娜 C6 互斥）——与引擎共用 teammateBuffGateBlocks（r403 起只问组拥有者）
  const gateBlocked = teammateBuffGateBlocks(mechanicTeam, groups)

  const out: Array<{ id: string; enabled: boolean }> = []
  // 遍历所有队友 buff 组（保持 groups 顺序 = 抽取前写入对象键序）
  for (const group of groups) {
    const agentId = group.id
    const cinemaLevel = teamCinema[agentId]
    const inTeam = cinemaLevel !== undefined

    for (const buff of group.buffs) {
      const sourceLabel = buff.source?.zhCN ?? buff.sourceLabel.zhCN ?? ''
      const requiredCinema = parseCinemaRequirement(sourceLabel)
      const baseShouldEnable = inTeam && cinemaLevel >= requiredCinema
      // CC-64c：波可娜 C6 base 条互斥也经 teammateBuffGate（pulchra.ts 声明；原为此处写死 1351 分支）
      let shouldEnable = baseShouldEnable && !gateBlocked.has(buff.id)
      // 通用额外能力门控（CC-203 表 + CC-206 同一求值函数）：引擎门控关 ⇒ 默认不勾。
      // CC-199：按组 id（= 拥有者）查，不按 buff.ownerId——catalog 里 1411/1581/1511 的 ownerId 是拼音 slug
      // （youye/remielle/nangongyu），按它查恒 undefined ⇒ 柚叶额外能力曾无条件生效。
      if (shouldEnable && aaGates.get(buff.id) === false) shouldEnable = false
      out.push({ id: buff.id, enabled: shouldEnable })
    }
  }
  return out
}

/** 配置装配只读的目录能力；既可由 UI catalog 提供，也可由任务捕获的数据提供。 */
export type ConfigCatalogReader = Readonly<Pick<ReturnType<typeof useCatalogStore>,
  | 'ready' | 'teammateBuffsReady' | 'teammateBuffsLoaded' | 'buildRecsLoaded'
  | 'teammateBuffGroups' | 'displayAgents' | 'displayWEngines' | 'displayDriveDiscSets'
  | 'driveDiscSetsMap' | 'statRules' | 'getAgent' | 'getWEngine' | 'getBuildRecommendation'
>>

/**
 * 配置的唯一 Implementation：显式注入只读目录，不查找 active Pinia、不加载数据。
 * UI store 和独立场景使用同一套装配/派生规则；独立调用方负责 effectScope 生命周期。
 *
 * `initialState`（可选，2026-10-01 arena-C r369）= 独立场景的**出生态**：键 = `$state` 的键，值必须是调用方
 * 独占的深拷贝（`composables/analysisScenario#createAnalysisScenario` 负责拷贝）。它在任何依赖 state 的
 * watcher 注册之前写入（见下方「独立场景出生态」段），watcher 只见出生之后的修改。UI store 不传，行为不变。
 */
export function createConfigModel(
  catalogStore: ConfigCatalogReader,
  initialState?: Readonly<Record<string, unknown>>,
  /**
   * 用户记忆端口（可选，注入式；2026-10-09）。缺省 = **无记忆**：派生值说了算（= 本改动前的行为）。
   * UI store 由 `useConfigStore` 注入 `stores/memory.ts` 的端口；独立分析场景（`analysisScenario`）
   * **刻意不注入**——场景必须与 UI 现场隔离，读记忆会让分析结果取决于用户的持久偏好。
   * 只在重放记忆、同步队伍 buff 时读取，在显式手调入口写入；试算 setter 不触碰端口。
   */
  memoryPort?: () => ConfigMemoryPort | null,
) {

  // 3人队伍
  const team = ref<CharacterConfig[]>([
    defaultCharacter(0, '', 'physical'),
    defaultCharacter(1, '', 'physical'),
    defaultCharacter(2, '', 'physical'),
  ])

  // 全局 Buff 表
  const globalBuffs = ref<GlobalBuffRow[]>(defaultGlobalBuffs())

  // 队友 Buff 选择（buffId -> { enabled, coverage }）
  const teammateBuffSelections = ref<Record<string, { enabled: boolean; coverage: number }>>({})

  // 音擎效果覆盖率（effectId -> 0-100）：**只存用户手调值**；表里没有的键按自动折算值、再没有按 100%——
  // 合成在 calc 里（`effectiveWEngineCoverages`，结算侧与界面共用；r706 起 store 不再缓存自动值）
  const wEngineEffectCoverages = ref<Record<string, number>>({})

  // 驱动盘套装效果覆盖率（effectId -> 0-100）：条件类 4pc/2pc 效果的 uptime 折算，与音擎覆盖率同模式
  const discEffectCoverages = ref<Record<string, number>>({})

  /**
   * 队友 Buff 覆盖率的**手调**记录（buffId -> 0-100）：只有用户拖过滑块（或从记忆恢复）才有键。
   *
   * 与 `discEffectCoverages` 同款语义（「表里已有的键 = 手调过」）。为什么需要单独一张表：
   * `teammateBuffSelections` 的条目**在 sync 时就带 coverage: 100**（派生启用），因此「用户把滑块拖到 100」
   * 与「从没碰过」在那张表里长得一模一样；而队友 buff 的自动折算（`data/teammateBuffTriggerCoverage.ts`）
   * 必须**手调优先**，否则用户显式拨到 100 也会被折算值盖掉（音擎/驱动盘两张表正是靠「只存手调值」做到这点）。
   */
  const teammateBuffManualCoverages = ref<Record<string, number>>({})

  /**
   * 按槽位记录「副词条分配被用户手改过」（2026-10-18，用户裁决「不是什么时候都开，改了就用」）。
   * 置位 = `setSubStatCount`；清除 = `applyBuildRecommendationForSlot`（那是显式「恢复自动分配」的动作）。
   * 用途只有一个：副词条预算设置变化时**不覆盖**手改过的槽位（见下方 watcher 的注释）。
   */
  const subStatAllocationManual = ref<Record<number, boolean>>({})
  function setDiscEffectCoverage(effectId: string, coverage: number) {
    discEffectCoverages.value[effectId] = Math.max(0, Math.min(100, coverage))
  }
  function setUserDiscEffectCoverage(effectId: string, coverage: number) {
    setDiscEffectCoverage(effectId, coverage)
    memoryPort?.()?.recordEquipmentCoverage('discEffectCoverages', effectId, discEffectCoverages.value[effectId])
  }
  function getDiscEffectCoverage(effectId: string): number {
    return discEffectCoverageOf(discEffectCoverages.value, effectId)
  }

  // 资源利用率（agentId:actionId -> { rate, cap }），用于把资源池上限折算为实际释放次数（CC-386：键随角色，见 ownerKeyOf）
  const resourceUtilization = ref<Record<string, ResourceUtilizationOverride>>({})
  // 机制模块通用可调参数：settingId -> 数值
  const mechanicSettings = ref<Record<string, number>>({})
  // 按角色槽位/机制命名的可调参数，例如蕾米 Q 虚耀分配
  const teamMechanicSettings = ref<Record<string, number>>({})
  // 每个角色异常积蓄利用率（0-1）：默认 1（应用率已由执行次数体现，支援/防护同样按实际招式积蓄——
  // 旧「支援/防护 0.1」启发式会把丽娜等电异常支援的总积蓄 ÷10，与实际应用量不符；用户可经滑块微调）
  // CC-386：key = agentId（不是槽位）
  const anomalyUtilizationRates = ref<Record<string, number>>({})
  /**
   * 开局空窗（秒）：本局从 0 到第一次成功施加属性异常之间没有任何异常状态的时间。
   * 队伍级单值（不是按角色）——「第一次烧起来」是全队共同的事实，不属于某一个角色。
   * **配装/打法相关的输入，不是游戏常数**（实测跨队 12s ~ 156s 都有）⇒ 不设默认值，
   * 0 = 旧行为（从 t=0 就挂着异常），由用户按本场自行标注。
   */
  const anomalyOpeningGapSeconds = ref<number>(0)
  // 每个元素/角色的结算占比覆盖：key = `${element}:${agentId}`（CC-386），值为0-1
  const anomalySettlementShares = ref<Record<string, number>>({})

  // 敌人配置
  const enemy = ref<EnemyConfig>(defaultEnemy())

  // 合轴率覆盖（agentId → moveId → ratio 0-1）
  // 用户在结果页调节，覆盖倍率表中的默认值（默认0）。
  // CC-388：键 = agentId（经 ownerKeyOf，同 CC-386），不是槽位——招式 id 跨角色共用（basic_attack 52 人 / evade_assist 4 人），
  // 按槽位存时换人会把上一个角色的普攻合轴率原样给新角色。整表快照 / 还原只走 getComboAlignState / setComboAlignState。
  const comboAlignOverrides = ref<Record<string, Record<string, number>>>({})

  // 失衡轴配置
  const stunAxes = ref<import('@/types/resource').StunAxis[]>([])
  // 条件轴方案（按资源量自选轴：resolveStunAxisPlan 按 when 命中；存在时优先于 stunAxes）
  const stunAxisPlans = ref<import('@/types/resource').StunAxisPlan[]>([])
  const useStunAxis = ref(false)
  const cloneJson = <T>(v: T): T => JSON.parse(JSON.stringify(v))
  /** 轴状态深拷贝（快照用；与 store 不共享对象） */
  function getAxisState(): StunAxisState {
    return { stunAxes: cloneJson(stunAxes.value), stunAxisPlans: cloneJson(stunAxisPlans.value), useStunAxis: useStunAxis.value }
  }
  /**
   * 整体写回轴状态（深拷贝写入：同一份快照可反复恢复，store 后续编辑不会改到快照）。
   *
   * ⚠ **写入口同时做「动作规范序」**（用户口径 2026-11-03「顺序几乎没啥用」）：每个轴的动作按
   * `startTime` 稳定升序落盘（`utils/axisOrder.ts#canonicalizeAxis`）⇒ store 里永远是时间序，
   * 编辑器列表 / 逐窗兑现图 / 异常逐窗标注（`srcIndex` = 数组下标）三处天然同序。
   * 预设在自己 JSON 里怎么写顺序都不再影响结果（`preset-1371-1391-1451` 就是乱序的）。
   */
  function setAxisState(s: StunAxisState) {
    stunAxes.value.splice(0, stunAxes.value.length, ...cloneJson(s.stunAxes).map(ax => canonicalizeAxis(ax)))
    stunAxisPlans.value.splice(0, stunAxisPlans.value.length, ...cloneJson(s.stunAxisPlans).map(plan => ({
      ...plan,
      axes: plan.axes?.map(ax => canonicalizeAxis(ax)),
    })))
    useStunAxis.value = s.useStunAxis
  }
  /**
   * 应用轴预设：条件方案与固定轴**互斥**写入（resolveAxes 优先级 plans > stunAxes > 自动，留着另一条会遮蔽或被遮蔽），
   * 写入后打开总开关。预设两者皆空 ⇒ 什么都不改、返回 false（内置预设全部非空，见 stunAxisState.test）。
   */
  function applyStunAxisPreset(p: { axes?: StunAxisState['stunAxes']; plans?: StunAxisState['stunAxisPlans'] }): boolean {
    const plans = p.plans?.length ? p.plans : null
    const axes = !plans && p.axes?.length ? p.axes : null
    if (!plans && !axes) return false
    setAxisState({ stunAxes: axes ?? [], stunAxisPlans: plans ?? [], useStunAxis: true })
    return true
  }
  // 章鱼自动轴（队伍含伊德海莉 1051 时按 章×有琉 自动开失衡轴并选预设；手动配置过轴时让路）
  const autoYidhariAxis = ref(true)
  /**
   * **手动锁定交互**开关（用户口径 2026-10-06）：
   * 「用户选择交互次数已经确定了交互这一块的难度设置，就可以尽量满足，自动调整合轴率和其他内容来做到。
   *  实在做不到就说哪里做不到。用户没选择交互，就自动计算低交互与高交互，也就是难度曲线的计算了」。
   *
   * 勾选 ⇒ 用户在交互栏填的次数 = **用户明确意图**，引擎不改结构（不缩交互），装不下时如实上报截断；
   * 不勾选（缺省）⇒ 现状逐位不变：超预算时自动降配缩交互，服务难度曲线。
   *
   * 同款先例 = 锁失衡次数（`enemy.stunCountLock ≥ 0`，`resourceCalc/solveTeam.ts#stageResolveFeasibility`
   * 的 `lockedStunCount < 0` 闸门）：「用户明确意图 ⇒ 引擎不改结构」。
   * ⚠ 本开关只管**要不要降配**（整块跳过），不改降配内部的选档策略（`resourceCalc/feasibilitySearch.ts`）。
   */
  const interactionsLocked = ref(false)
  /**
   * 平A池权重与交互的分配策略（默认 `'balanced'`）。
   *
   * · `'static'`   = **不跑策略**：用静态默认权重（强攻/异常/击破=1、支援/防护=0）或用户手填值。
   *   —— 难度曲线「全关」档的落点，也把手填权重的自由度还回来（此前默认跑 B 后没有静态模式了）。
   * · `'balanced'` = **边际均衡（B）**：按团队总伤在槽位间转移平A时间（≈3 倍求值）——默认。
   * · `'joint'`    = **多杠杆联合（C，更慢）**：均衡 + **弹刀次数**阶梯（≈15~20 次求值 ~1.5s）；
   *   硬门 = 不发生时间线截断（前台净占用 ≤ 预算）——用户口径「弹刀多了也不能超过总时间」。
   * · `'zero'` / `'interaction-optimum'` / `'max'` = 0 交互 / 自动最优交互 / 最高操作难度。
   *
   * 切到 `'static'` **不还原**已写回的权重/弹刀（B 只承诺权重、不承担还原，用户 2026-09-10 已裁决）：
   * 要回到干净静态值，重新套一次预设即可。策略映射单源 = `timeWeightAllocation#timeWeightStrategyIdForMode`。
   */
  const timeWeightStrategy = ref<TimeWeightMode>('balanced')
  function setTimeWeightStrategy(v: TimeWeightMode) {
    timeWeightStrategy.value = v
    if (v !== 'balanced') setMechanicSetting(BALANCED_FAST_APPROXIMATION_SETTING, 0)
  }

  // ========== Computed ==========

  function getAgent(slot: number): Agent | null {
    const id = team.value[slot]?.agentId
    if (!id) return null
    return catalogStore.getAgent(id) ?? null
  }

  function getWEngine(slot: number): WEngine | null {
    const id = team.value[slot]?.wEngineId
    if (!id) return null
    return catalogStore.getWEngine(id) ?? null
  }

  // 队伍中已选的角色 ID（用于过滤重复选择）
  const usedAgentIds = computed<string[]>(() =>
    team.value.map(c => c.agentId).filter(Boolean)
  )

  // ========== Actions - 队伍 ==========

  /**
   * 换人 + 自动推荐。
   * opts.defer = 批量换人（applyTeamPreset）时挂起同步/推荐副作用，
   * 避免 3 次 setAgent 各跑一遍配装推荐（副词条默认分配）；由调用方最后统一触发。
   */
  function setAgent(slot: number, agentId: string, opts?: { defer?: boolean }) {
    const char = team.value[slot]
    if (!char) return
    char.agentId = agentId
    // CC-267：换人 = **全部**动作次数回到模板值（ACTION_COUNT_BOUNDS 全集，含嘲讽取消 / 仪玄系 / 普罗米娅等专属字段），
    // 再由下方按新角色预填基准。修前只重置弹刀 / 闪反 / 格挡 / 双反 / 平A权重，上一个角色的专属次数留在槽上：
    // liveInteractions 对任意槽都读 tauntCancel / perfectBlock / yixuanPerfectBlock ⇒ 散点 104 预设 x 全体虚高，
    // 仪玄 / 普罗米娅预设伤害随用户残留值变（实测 −23% ~ +2%）。本行让逐预设循环不再需要 restoreActionCounts（已删）。
    {
      const tpl = defaultCharacter(slot, agentId, '')
      for (const f of Object.keys(ACTION_COUNT_BOUNDS) as ActionCountField[]) (char as Record<ActionCountField, number | undefined>)[f] = tpl[f]
      // CC-268：潜能同属「随角色」字段且没有任何分析器 / applyTeamPreset 显式设置 ⇒ 上一个角色的潜能会漏给新角色
      // （散点实测：用户槽潜能 1 时 40/104 预设伤害变化，最多 −20.7%，艾莲 / 悠真（harumasa 1201）/ 零号安比模块与 spec 公式 p 变量读它）。
      // 命座 / 精炼不在此重置：所有分析器与 applyTeamPreset 都显式设置；主页换人保留用户所选档位是有意的 UX。
      char.potentialLevel = tpl.potentialLevel
      char.potentialEnabled = tpl.potentialEnabled
      // replay 等级属于上一个角色快照；换人必须清除，adapter 会在 setAgent 后重新写入。
      delete char.skillLevelsByType
    }

    const agent = catalogStore.getAgent(agentId)
    if (agent) {
      // 手动队默认会打（用户口径 2026-09-04「接线」）：换人即按 角色专属默认 > 正反馈排除 > 职业基准
      // 预填交互次数（相当于帮用户填好，用户可改）；预设显式 interactions 在 setAgent 之后应用会覆盖本预填。
      const base = interactionBaselineFor(agentId, agent.specialty)
      char.parryCount = base.parry
      char.dodgeCounterCount = base.dodge
      char.blockCount = base.block
      char.dualCounterCount = base.dual
      // CC-264：连携按单一来源预填（预设显式声明仍在其后覆盖）。
      // 用户 2026-10-18：支援/防护连携默认 0（见 ASSIST_ACTION_BASELINE 的 @fact）。
      char.chainCountPerStun = chainBaselineFor(agent.specialty)

      // 自动推荐音擎：优先该角色的专属音擎（ownerAgentId），其次同职业第一个 S 级，最后任意 S 级
      const wEngines = catalogStore.displayWEngines
      const exclusive = signatureWEngineOf(catalogStore, agentId)
      const sameSpecialty = wEngines.filter(
        w => w.rarity === 'S' && w.specialty === agent.specialty
      )
      if (exclusive) {
        char.wEngineId = exclusive.id
      } else if (sameSpecialty.length > 0) {
        char.wEngineId = sameSpecialty[0].id
      } else {
        const sRanked = wEngines.filter(w => w.rarity === 'S')
        char.wEngineId = sRanked[0]?.id || ''
      }

      // 自动设置驱动盘5号位主词条
      /**
       * ⚠ **必须有 else 清空**（2026-10-23 修跨队泄漏，判据 `allAgentsGuards` 历史无关项）：
       * 修前只在「新角色有伤害元素」时写、无元素时**不动作**，于是上一个角色的 5 号位主词条残留
       * （实测：上一队佩洛伊斯留 `etherDmg`，换到蕾米埃尔后 5 号位仍是 etherDmg ⇒
       *  B→A 与全新直达 A 的面板不同）。
       * 蕾米埃尔最常触发：她 `damageElement = lumiflux`，而流明不是伤害元素
       * （`ELEMENT_FIELD_PREFIX` 无该键）⇒ `elementStatKey` 返回 undefined ⇒ 旧值永远清不掉。
       */
      const dmgKey = elementStatKey('dmg', agent.damageElement) // CC-225 单一来源
      if (char.driveDisc.mainStats) {
        if (dmgKey) char.driveDisc.mainStats[5] = dmgKey
        else delete char.driveDisc.mainStats[5]
      }

      // 自动设置平A时间分配权重：蕾米埃尔、支援、防护默认不分配平A时间
      char.basicAttackTimeWeight = defaultBasicAttackTimeWeight(agent)

      // 先给一个兜底套装；如果配装推荐已加载，下面会被推荐配置覆盖
      const sets = catalogStore.displayDriveDiscSets
      if (sets.length > 0) {
        char.driveDisc.fourPieceSetId = sets[0].id
        char.driveDisc.twoPieceSetId = sets[0].id
      }
      // 换人 ⇒ 清掉上一个角色的 2+2+2 开关（否则残留的「第三套」会把新角色的兜底套也降成 2 件）
      char.driveDisc.thirdTwoPieceSetId = ''

      if (!opts?.defer) {
        syncTeammateBuffsFromTeam()
        applyBuildRecommendationForSlot(slot)
      }
    } else {
      // CC-340：清空槽位（setAgent(slot, '')）时一并清空音擎，避免旧角色的专武残留在空槽上
      char.wEngineId = ''
      if (!opts?.defer) syncTeammateBuffsFromTeam()
    }
  }

  function setCinemaLevel(slot: number, level: number) {
    const char = team.value[slot]
    if (char) {
      char.cinemaLevel = Math.max(0, Math.min(6, level))
    }
  }

  function setPotentialLevel(slot: number, level: number) {
    const char = team.value[slot]
    if (char) {
      char.potentialLevel = Math.max(1, Math.min(6, level))
    }
  }

  /** 潜能开关（2026-11-01）：关 = 潜能整条不生效（等价潜能 I），档位保留。 */
  function setPotentialEnabled(slot: number, on: boolean) {
    const char = team.value[slot]
    if (char) char.potentialEnabled = !!on
  }

  function setWEngine(slot: number, wEngineId: string) {
    const char = team.value[slot]
    if (char) char.wEngineId = wEngineId
  }

  function setWEngineModLevel(slot: number, level: number) {
    const char = team.value[slot]
    if (char) char.wEngineModLevel = Math.max(1, Math.min(5, level))
  }

  function setFourPieceSet(slot: number, setId: string) {
    const char = team.value[slot]
    if (char) char.driveDisc.fourPieceSetId = setId
  }

  function setTwoPieceSet(slot: number, setId: string) {
    const char = team.value[slot]
    if (char) char.driveDisc.twoPieceSetId = setId
  }

  /**
   * 第三套（2 件套）—— **2+2+2 形态的开关**（用户 2026-10-29：「该带摇摆2+月光2+34400×2」）。
   * 置位后 `fourPieceSetId` / `twoPieceSetId` 也只按 2 件计（4 件段不生效）；传空 = 回到 4+2。
   * 形态解析的唯一事实源在 `core/buff.ts#resolveDiscSetPieces`，store 只存不判。
   */
  function setThirdTwoPieceSet(slot: number, setId: string) {
    const char = team.value[slot]
    if (char) char.driveDisc.thirdTwoPieceSetId = setId || undefined
  }

  function rememberAgentPanel(slot: number, patch: AgentPanelMemory) {
    const agentId = team.value[slot]?.agentId
    if (agentId) memoryPort?.()?.recordAgentPanel(agentId, patch)
  }

  function setMainStat(slot: number, slotNum: 4 | 5 | 6, statId: string) {
    const char = team.value[slot]
    if (!char?.driveDisc.mainStats) return
    char.driveDisc.mainStats[slotNum] = statId
    rememberAgentPanel(slot, { mainStats: { ...char.driveDisc.mainStats } })
  }

  /**
   * 整份替换某槽的副词条分配（「最优分配」这类**由计算得出**的一次性写入）。
   *
   * 与 `setSubStatCount` 的区别只在「一次写整表」（不必逐键写 54 次）；语义相同：写进去的分配此后
   * **不再跟随预算设置重算**（置 `subStatAllocationManual`）——否则用户改一次「单属性上限」，
   * 算出来的最优解就会被廉价默认档静默换掉（ENGINE_PIPELINE_GUIDE §4 坑 53 的 B 档纪律）。
   * 清除手动标记仍走 `applyBuildRecommendationForSlot`（显式「恢复自动分配」）。
   *
   * @fact ui:副词条分配/最优写入 口径: 由计算得出的整表分配（主页「最优分配」）与手改同档——写入即标记 manual，预算设置变化不得覆盖；恢复自动分配的唯一动作是「配装推荐·一键应用」 | 据 用户@2026-10-25「可以给一个最优计算的按钮」·复核@2026-12-02 | 验 src/stores/__tests__/substatBudgetManual.test.ts | 锚 src/stores/config.ts#setSubStatAllocation | 信 确认
   * ⟳复核: 若预算档语义（单属性上限 / 总步数档）或「一键应用」的清除语义改动，重核本标记的置位/清除点 | 到期 2027-04-30
   */
  function setSubStatAllocation(slot: number, alloc: Record<string, number>) {
    const char = team.value[slot]
    if (!char?.driveDisc) return
    char.driveDisc.subStatAllocation = normalizeSubstatAllocation(alloc)
    subStatAllocationManual.value[slot] = true
    rememberAgentPanel(slot, { subStatAllocation: { ...char.driveDisc.subStatAllocation }, subStatAllocationManual: true })
  }

  function setSubStatCount(slot: number, statId: string, count: number) {
    const char = team.value[slot]
    if (!char?.driveDisc.subStatAllocation) return
    const pool = catalogStore.statRules?.driveDisc.subStatPool ?? []
    if (pool.length > 0 && !pool.includes(statId)) {
      delete char.driveDisc.subStatAllocation[statId]
      return
    }
    const safeCount = Math.max(0, Math.min(54, count))
    if (safeCount <= 0) delete char.driveDisc.subStatAllocation[statId]
    else char.driveDisc.subStatAllocation[statId] = safeCount
    // 手改即离开「自动分配」：之后改预算设置不再覆盖这一槽（用户 2026-10-18 裁决）
    subStatAllocationManual.value[slot] = true
    rememberAgentPanel(slot, { subStatAllocation: { ...char.driveDisc.subStatAllocation }, subStatAllocationManual: true })
  }

  // ========== 角色动作次数：唯一写入通道 ==========
  //
  // 所有动作次数 / 平A时间权重字段都经 `setActionCount(slot, '<字段>', n)` 写入（上下界见模块级
  // ACTION_COUNT_BOUNDS / clampActionCount）。CC-357（r387）删掉了原 15 个一行包装的命名 setter
  // （`set<字段名>` 形式，如平A权重 / 各角色专属次数）：store 不再随角色数线性增长，新角色只需在界表加字段。
  // 锁：actionCountBounds.test.ts「store 不导出按字段命名的 setter」。
  function setActionCount(slot: number, field: ActionCountField, count: number) {
    const char = team.value[slot]
    if (char) char[field] = clampActionCount(field, count)
  }

  function getDefaultBasicAttackTimeWeight(agent?: Agent | null): number {
    return defaultBasicAttackTimeWeight(agent)
  }

  /**
   * CC-269：推荐套装按 **id** 解析（build-recommendations 每条都带 catalog 套装 id，类型必填），名字只作兜底且去首尾空白。
   * 修前只按 name_zh 全等匹配：数据里「雪兔梦游仙境 」带尾随空格 ⇒ 凯撒 / 赛斯 / 照 / 潘引壶四名防护的 4pc 解析失败，
   * 静默落到 setAgent 的兜底套装（displayDriveDiscSets[0]），全队 +18% 伤害的雪兔 teamBuff 从未进入推荐配装与散点。
   */
  function findDriveDiscSetForRecommendation(entry?: { id?: string; name_zh?: string; name_en?: string }) {
    if (!entry) return undefined
    const sets = catalogStore.displayDriveDiscSets
    const byId = entry.id ? sets.find(set => set.id === String(entry.id)) : undefined
    if (byId) return byId
    const name = (entry.name_zh || entry.name_en || '').trim()
    if (!name) return undefined
    return sets.find(set => localized(set.name).trim() === name)
  }

  // @fact optimizer:推荐配装/百暴基线 口径: 推荐配装的百暴基线接队友拐力（队友面板暴击 / 全局 Buff / 覆盖率，与伤害管线同源 resolveSlotPanelBuffInputs），解析器由编排层注册（stores/config.ts#setRecommendationTeamPanelResolver），未注册 = 只算角色自身面板 | 据 用户@2026-10-29（「推荐配装接一下队友暴击……接了更真实。不然给别人溢出了别人看着也奇怪」）·复核@2026-12-02 | 验 src/composables/__tests__/substatCritOverflow.test.ts | 锚 src/composables/teamAwareRecommendation.ts#installTeamAwareBuildRecommendation | 信 确认
  // ⟳复核: 若队友面板输入的 5 步加工（门控/覆盖率/全局 Buff）拆改，或推荐配装改走另一条取数路径，重核本端口与未注册降级路径 | 到期 2027-04-30
  /** 自动/手动应用当前角色的配装推荐：专武、驱动盘、主词条、副词条 */
  function applyBuildRecommendationForSlot(slot: number): boolean {
    const char = team.value[slot]
    if (!char?.agentId) return false
    const rec = catalogStore.getBuildRecommendation(char.agentId)
    if (!rec) return false

    if (rec.wengine?.catalog_wengine_id) {
      char.wEngineId = rec.wengine.catalog_wengine_id
    }

    const fourPieceSet = findDriveDiscSetForRecommendation(rec.drive_disc_sets.four_piece)
    if (fourPieceSet) char.driveDisc.fourPieceSetId = fourPieceSet.id

    const twoPieceSet = findDriveDiscSetForRecommendation(rec.drive_disc_sets.two_piece)
    if (twoPieceSet) char.driveDisc.twoPieceSetId = twoPieceSet.id

    // 第三套 2 件套（推荐条目给了就进 2+2+2 形态；没给要**清空**——一键应用 = 显式定义整套配装，
    // 不能把上一套手捏的第三套留在槽上）
    const thirdPieceSet = findDriveDiscSetForRecommendation(rec.drive_disc_sets.third_two_piece)
    char.driveDisc.thirdTwoPieceSetId = thirdPieceSet?.id

    for (const slotNum of [4, 5, 6] as const) {
      const recStat = rec.main_stats[String(slotNum) as '4' | '5' | '6']
      const statId = recStat ? REC_MAIN_STAT_MAP[recStat.name] : undefined
      if (statId) char.driveDisc.mainStats[slotNum] = statId
    }

    // 这是显式的「恢复自动分配」动作 ⇒ 清掉手改标记（用户手改后的预算变更不再覆盖本槽）
    char.driveDisc.subStatAllocation = {}
    subStatAllocationManual.value[slot] = false
    if (rec.substats.length) {
      const agent = catalogStore.getAgent(char.agentId)
      const wEngine = char.wEngineId ? catalogStore.getWEngine(char.wEngineId) : undefined
      if (agent) {
        // 默认分配（用户口径 2026-08：按模板优先序填词条，暴击填到「百暴」）；0 = 该档默认总步数。
        // CC-186（第 209 轮）：原 `optimizer.useDefault=0` 整队贪心分支已删——该设置自引入起从无写入点（无 UI / 导入 / 持久化），
        // 分支生产不可达，它写的 perSlotMarginalGains 永远为空。求最优走编排层真实伤害精修（composables/substatOptimizer.ts）。
        // 详见 docs/mcp-stun-dual-source.md §24.33。
        // 预算（设置键 / 缺省 / 分档）与写回规整的唯一来源在 core/substatOptimizer（arena-D 第 361 轮）
        // ⚠ 必须带 `panelHooks`（2026-10-18 百暴溢出修复）：`calcPanel` 只跑 buff 管线，角色模块的
        // `applyPanel`（核心被动/额外能力/影画面板段）与 3/5 命技能等级通用规则只在编排层派发。
        // 不带 ⇒「百暴」基线读到没跑角色面板的暴击率：实测 8/62 角色把暴击词条配到溢出
        // （希格莉德基线 19.4% / 真实 85.4% ⇒ 满 20 步后 133.4%，浪费 13 步）。
        // 队友面板输入：编排层注册了解析器就接（2026-10-29，见文件头「队友面板输入端口」）——
        // 本 +16% 暴击这类队友拐力进百暴基线，推荐分配不再把暴击配到溢出；
        // 未注册 ⇒ 退回旧口径（`teammateBuffs: []`，只补角色自身面板，行为逐位不变）。
        const teamInputs = recommendationTeamPanelResolver?.(slot)
        const teamPanelHooks = teamInputs
          ? { sourcePanels: teamInputs.sourcePanels, withTeamPanelEffects: true }
          : {}
        const alloc = computeDefaultSubStatAllocation({
          agent,
          wEngine,
          driveDiscConfig: char.driveDisc,
          setsMap: catalogStore.driveDiscSetsMap,
          teammateBuffs: teamInputs?.teammateBuffs ?? [],
          statRules: catalogStore.statRules,
          ...resolveSubstatBudget(getTemplate(agent), getMechanicSetting),
          config: {
            cinemaLevel: char.cinemaLevel,
            wEngineModLevel: char.wEngineModLevel,
            potentialLevel: effectivePotentialLevelOf(char.potentialLevel, char.potentialEnabled),
            sourcePanelsByOwner: teamInputs?.sourcePanelsByOwner,
            effectCoverageMap: teamInputs?.effectCoverageMap,
            enemyWeakness: enemy.value.weakness,
          },
          panelHooks: {
            slot,
            // 机制滑块：store 是唯一写入方，直接读 state + 声明缺省（与
            // composables/resourceCalc/panelPhases.ts#resolveMechanicSettings 同一份数据，但 store 不能 import composables）
            settings: resolveMechanicSettingMap(mechanicSettings.value, getRegisteredMechanicSettings()),
            // 额外能力门控：与 computePanelPhases 同源（spec.additionalAbility → evalAdditionalAbility）。
            // 推荐配装不接队友 buff，但门控要看**队友职业/属性**（如希格莉德「队伍中存在支援或击破」⇒ +840 攻击），
            // 所以队伍快照照传、buff 列表仍为空。
            additionalAbilityActive: (() => {
              const spec = getAgentSpec(agent.id)?.additionalAbility
              if (!spec) return undefined
              const members = team.value.map((c, s) => ({
                slot: s,
                agentId: c.agentId,
                agent: c.agentId ? catalogStore.getAgent(c.agentId) ?? null : null,
                cinemaLevel: c.cinemaLevel,
                potentialLevel: effectivePotentialLevelOf(c.potentialLevel, c.potentialEnabled),
                wEngineId: c.wEngineId,
                wEngineModLevel: c.wEngineModLevel,
              }))
              return evalAdditionalAbility(members, slot, agent, spec) ? 1 : 0
            })(),
            team: team.value.map((c, s) => ({
              slot: s,
              agentId: c.agentId,
              agent: c.agentId ? catalogStore.getAgent(c.agentId) ?? null : null,
              cinemaLevel: c.cinemaLevel,
              potentialLevel: effectivePotentialLevelOf(c.potentialLevel, c.potentialEnabled),
              wEngineId: c.wEngineId,
              wEngineModLevel: c.wEngineModLevel,
            })),
            enemyStunVuln: enemy.value.stunVuln,
            ...teamPanelHooks,
          },
        })
        char.driveDisc.subStatAllocation = normalizeSubstatAllocation(alloc)
      }
    }

    return true
  }

  /** 获取某角色某招式的合轴率覆盖值，无覆盖时返回 defaultValue */
  function getComboAlignOverride(slot: number, moveId: string, defaultValue: number = 0): number {
    const owner = ownerKeyOf(slot)
    return (owner ? comboAlignOverrides.value[owner]?.[moveId] : undefined) ?? defaultValue
  }

  /** 设置某角色某招式的合轴率覆盖值 */
  function setComboAlignOverride(slot: number, moveId: string, ratio: number) {
    const owner = ownerKeyOf(slot)
    if (!owner) return
    if (!comboAlignOverrides.value[owner]) {
      comboAlignOverrides.value[owner] = {}
    }
    comboAlignOverrides.value[owner][moveId] = Math.max(0, Math.min(1, ratio))
  }

  /** 清除某角色所有合轴率覆盖 */
  function clearComboAlignOverrides(slot: number) {
    const owner = ownerKeyOf(slot)
    if (owner) delete comboAlignOverrides.value[owner]
  }

  /** 合轴率覆盖整表快照（深拷贝；调用方当不透明值保存，不要按键形态读写——见 CC-388） */
  function getComboAlignState(): ComboAlignState {
    return JSON.parse(JSON.stringify(comboAlignOverrides.value))
  }

  /** 用 getComboAlignState 的快照整表还原（深拷贝，快照本身不被后续写入改动） */
  function setComboAlignState(s: ComboAlignState) {
    comboAlignOverrides.value = JSON.parse(JSON.stringify(s))
  }

  // ========== Actions - 全局 Buff ==========

  function addGlobalBuff() {
    const id = 'b' + Date.now()
    globalBuffs.value.push({
      id,
      name: '新buff',
      stat: 'atkPct',
      value: 0,
      enabled: true,
      targetSkillType: 'all',
    })
  }

  function removeGlobalBuff(id: string) {
    const idx = globalBuffs.value.findIndex(b => b.id === id)
    if (idx > -1) globalBuffs.value.splice(idx, 1)
  }

  function updateGlobalBuff(id: string, patch: Partial<GlobalBuffRow>) {
    const buff = globalBuffs.value.find(b => b.id === id)
    if (buff) Object.assign(buff, patch)
  }

  // ========== Actions - 队友 Buff ==========

  function toggleTeammateBuff(buffId: string, enabled: boolean) {
    if (!teammateBuffSelections.value[buffId]) {
      teammateBuffSelections.value[buffId] = { enabled, coverage: 100 }
    } else {
      teammateBuffSelections.value[buffId].enabled = enabled
    }
    // 记进用户记忆（自动分层：开关 → 队伍层；记忆模式关闭时端口不落盘）。
    // 队伍身份 = 成员 agentId 集合、顺序无关（memoryFile#teamKeyOf）。
    memoryPort?.()?.recordEnabled(teamKeyOf(team.value), teamLabelOf(team.value, aid => catalogStore.getAgent(aid)?.name.zhCN || aid), buffId, enabled)
  }

  function setTeammateBuffCoverage(buffId: string, coverage: number) {
    const clamped = Math.max(0, Math.min(100, coverage))
    // 手调标记（与 discEffectCoverages 同款：只有手调过的条才有键）⇒ 自动折算不再覆盖它
    teammateBuffManualCoverages.value[buffId] = clamped
    if (!teammateBuffSelections.value[buffId]) {
      teammateBuffSelections.value[buffId] = { enabled: false, coverage: clamped }
    } else {
      teammateBuffSelections.value[buffId].coverage = clamped
    }
    // 记进用户记忆（自动分层：覆盖率 → 全局层，跨队通用）
    memoryPort?.()?.recordCoverage(buffId, clamped)
  }

  /**
   * 让记忆在**当前配置**上生效（导入记忆 / 加载具名槽 / 恢复出厂之后调用）。
   * 做法 = 清掉队友 buff 选择表再重跑一次 `syncTeammateBuffsFromTeam()`：
   * 派生值重新算「默认该启用吗」，记忆层再覆盖上去 ⇒ 两层语义一条路径，
   * 不会出现「有的条走记忆、有的条走陈旧缓存」的半新半旧状态。
   *
   * 开关与覆盖率都要落地（两者是**不同层**的记忆：开关在队伍层、覆盖率在全局层）：
   * - `enabled`：sync 逐条按 `resolveEnabled(队伍层 → 全局层) ?? 派生值` 写；
   * - `coverage`：sync 只在**建新条目**时写 100（覆盖率是用户手调值、不是派生值，sync 刻意不碰已有条目）
   *   ⇒ 这里在 sync 之后对**有记忆的条**补写一次，否则「恢复出厂后再加载备份」会丢掉覆盖率（实测抓到）。
   *
   * 同时重放全局记忆里的手调参数；不换队员、装备或敌人，不碰未接入记忆的配置。
   * （用户裁决：恢复出厂 = 清记忆，不是重置整个 store）。
   */
  function applyMemoryReset() {
    const port = memoryPort?.()
    if (port) applyRememberedOverrides(port)
    teammateBuffSelections.value = {}
    // 手调标记同批清空（恢复出厂 = 清记忆）：否则旧的手调值会继续压住自动折算
    teammateBuffManualCoverages.value = {}
    syncTeammateBuffsFromTeam()
    if (!port) return
    const teamKey = teamKeyOf(team.value)
    for (const group of catalogStore.teammateBuffGroups) {
      for (const buff of group.buffs) {
        const coverage = port.resolveCoverage(teamKey, buff.id)
        if (coverage === undefined) continue
        const entry = teammateBuffSelections.value[buff.id]
        if (entry) entry.coverage = coverage
        // 记忆里的覆盖率 = 用户手调过的值 ⇒ 同样进手调表（自动折算不得覆盖）
        teammateBuffManualCoverages.value[buff.id] = coverage
      }
    }
  }

  function setWEngineEffectCoverage(effectId: string, coverage: number) {
    wEngineEffectCoverages.value[effectId] = Math.max(0, Math.min(100, coverage))
  }

  function setUserWEngineEffectCoverage(effectId: string, coverage: number) {
    setWEngineEffectCoverage(effectId, coverage)
    memoryPort?.()?.recordEquipmentCoverage('wEngineEffectCoverages', effectId, wEngineEffectCoverages.value[effectId])
  }

  /**
   * 手调表 ⊕ 自动折算值（数据源 = src/data/wEngineStackCoverage.ts，按执行行次数×持续/战斗时长折算）：
   * 表里已有的键（= 手调过）优先，自动值夹到 0–100；没有可补的自动值时返回 null（调用方直接用手调表）。
   * 唯一调用方：`useResourceCalc` 用本次资源结果同步合成有效表 `effectiveWEngineCoverages`（结算侧与界面共用，
   * 伤害不取决于任何写回时序，r700/r701；r706 删掉了界面专用的展示缓存）。
   */
  function mergeWEngineEffectCoverageAuto(auto: Record<string, number>): Record<string, number> | null {
    const manual = wEngineEffectCoverages.value
    let merged: Record<string, number> | null = null
    for (const [effectId, coverage] of Object.entries(auto)) {
      if (effectId in manual) continue
      if (!merged) merged = { ...manual }
      merged[effectId] = Math.max(0, Math.min(100, coverage))
    }
    return merged
  }

  /**
   * 手调表 ⊕ 驱动盘效果自动折算值（数据源 = `src/data/discSetCoverage.ts`，按执行行次数 × 持续 / 战斗时长折算）：
   * 表里已有的键（= 手调过）优先，自动值夹到 0–100；没有可补的自动值时返回 null（调用方直接用手调表）。
   * 与 `mergeWEngineEffectCoverageAuto` 同款，唯一调用方 = `useResourceCalc` 合成 `effectiveDiscEffectCoverages`。
   */
  function mergeDiscEffectCoverageAuto(auto: Record<string, number>): Record<string, number> | null {
    const manual = discEffectCoverages.value
    let merged: Record<string, number> | null = null
    for (const [effectId, coverage] of Object.entries(auto)) {
      if (effectId in manual) continue
      if (!merged) merged = { ...manual }
      merged[effectId] = Math.max(0, Math.min(100, coverage))
    }
    return merged
  }

  // CC-386：随角色的用户覆盖（资源利用率 / 异常积蓄利用率 / 异常结算份额）的**唯一键构造点**。
  // 键 = 槽上当前 agentId，不是槽位：换人（setAgent / 预设 / 独立场景直写 team）后旧角色的覆盖天然读不到，
  // 换回或挪槽时设置跟着角色走。修前按槽位存、引擎按槽位直读，换人不清 ⇒ 上一个角色的 0.3 利用率原样作用到新角色
  // （锁：stores/__tests__/agentKeyedOverridesCc386.test.ts）。对外 API 仍收槽位——调用方不必知道键的形态。
  // 空槽返回 null：读默认、写无效。
  function ownerKeyOf(slot: number): string | null {
    const agentId = team.value[slot]?.agentId
    return agentId ? agentId : null
  }

  function resourceUtilizationKey(slot: number, actionId: string): string | null {
    const owner = ownerKeyOf(slot)
    return owner ? `${owner}:${actionId}` : null
  }

  function getResourceUtilization(slot: number, actionId: string): ResourceUtilizationOverride {
    const key = resourceUtilizationKey(slot, actionId)
    return (key ? resourceUtilization.value[key] : undefined) ?? { rate: 1, cap: null }
  }

  /** 该槽当前角色的全部资源利用率覆盖（actionId -> 覆盖）。引擎经此读取，不自己拼键。 */
  function resourceUtilizationOf(slot: number): Record<string, ResourceUtilizationOverride> {
    const prefix = resourceUtilizationKey(slot, '')
    if (!prefix) return {}
    return Object.fromEntries(
      Object.entries(resourceUtilization.value)
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key.slice(prefix.length), value]),
    )
  }

  function normalizeResourceUtilization({ rate = 1, cap }: Partial<ResourceUtilizationOverride>): ResourceUtilizationOverride {
    return {
      rate: clampRatio(Number.isFinite(rate) ? rate : 1),
      cap: cap != null && Number.isFinite(Number(cap)) ? Math.max(0, Number(cap)) : null,
    }
  }

  function applyResourceUtilizationPatch(key: string, patch: Partial<ResourceUtilizationOverride>) {
    const next = normalizeResourceUtilization({ ...resourceUtilization.value[key], ...patch })
    resourceUtilization.value[key] = next
    return next
  }

  function setResourceUtilization(slot: number, actionId: string, patch: Partial<ResourceUtilizationOverride>) {
    const key = resourceUtilizationKey(slot, actionId)
    if (key) applyResourceUtilizationPatch(key, patch)
  }

  function setUserResourceUtilization(slot: number, actionId: string, patch: Partial<ResourceUtilizationOverride>) {
    const key = resourceUtilizationKey(slot, actionId)
    if (!key) return
    const next = applyResourceUtilizationPatch(key, patch)
    const port = memoryPort?.()
    if (!port) return
    // 只记此次手调的字段，不能把关记忆时暂改的另一半带进文件。
    const edited: Partial<ResourceUtilizationOverride> = {}
    if (patch.rate !== undefined) edited.rate = next.rate
    if (patch.cap !== undefined) edited.cap = next.cap
    port.recordResourceUtilization(key, edited)
  }

  function clearResourceUtilization(slot?: number, actionId?: string, port?: ConfigMemoryPort | null) {
    if (slot === undefined) {
      resourceUtilization.value = {}
      port?.clearResourceUtilization()
      return
    }
    const prefix = resourceUtilizationKey(slot, '')
    if (!prefix) return
    const match = actionId ? (key: string) => key === prefix + actionId : (key: string) => key.startsWith(prefix)
    for (const key of Object.keys(resourceUtilization.value)) if (match(key)) delete resourceUtilization.value[key]
    port?.clearResourceUtilization(match)
  }

  function resetResourceUtilization(slot?: number, actionId?: string) {
    clearResourceUtilization(slot, actionId)
  }

  function resetUserResourceUtilization(slot?: number, actionId?: string) {
    clearResourceUtilization(slot, actionId, memoryPort?.())
  }

  /** 读取机制模块声明参数的当前值 */
  function getMechanicSetting(id: string, fallback: number): number {
    return mechanicSettingOf(mechanicSettings.value, id, fallback)
  }

  /** 写入机制模块声明参数 */
  function setMechanicSetting(id: string, value: number) {
    mechanicSettings.value[id] = Number.isFinite(value) ? value : 0
  }

  /** 仅滑块 UI 走手调入口；曲线、预设预填等使用只改现场的 setMechanicSetting。 */
  function setUserMechanicSetting(id: string, value: number) {
    setMechanicSetting(id, value)
    const port = memoryPort?.()
    if (port && getRegisteredMechanicSettings().some(setting => setting.id === id)) {
      port.recordMechanicSetting(id, value)
    }
  }

  function applyRememberedOverrides(port: ConfigMemoryPort) {
    // 替换而非合并，加载别的记忆或出厂时不遗留上一份的手调键。
    const saved = port.readOverrides()
    resourceUtilization.value = Object.fromEntries(
      Object.entries(saved.resourceUtilization).map(([key, entry]) => [key, normalizeResourceUtilization(entry)]),
    )
    wEngineEffectCoverages.value = { ...saved.wEngineEffectCoverages }
    discEffectCoverages.value = { ...saved.discEffectCoverages }

    // B 类只恢复当前队伍中同 agentId 的条目；setAgent / applyTeamPreset 不调这里，换人不会套旧值。
    for (const char of team.value) {
      const savedPanel = saved.agentPanels[char.agentId]
      if (!savedPanel) continue
      if (savedPanel.mainStats) Object.assign(char.driveDisc.mainStats ??= {}, savedPanel.mainStats)
      if (savedPanel.subStatAllocation) {
        char.driveDisc.subStatAllocation = normalizeSubstatAllocation(savedPanel.subStatAllocation)
        subStatAllocationManual.value[char.slot] = savedPanel.subStatAllocationManual === true
      }
    }
    // C 类仅显式载入/导入时合并；Boss 预设仍直接写现场，不读旧 enemy。
    if (saved.enemy) Object.assign(enemy.value, cloneJson(saved.enemy))

    applyRememberedMechanicSettings(port)
  }

  function applyRememberedMechanicSettings(port: ConfigMemoryPort) {
    // 只恢复声明过的值，留住其它会话参数（保底目标、敌人的开关、配装预算等）。
    for (const { id } of getRegisteredMechanicSettings()) {
      const saved = port.resolveMechanicSetting(id)
      if (saved === undefined) delete mechanicSettings.value[id]
      else mechanicSettings.value[id] = saved
    }
  }

  function getTeamMechanicSetting(key: string, fallback: number): number {
    const value = teamMechanicSettings.value[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }

  function setTeamMechanicSetting(key: string, value: number) {
    teamMechanicSettings.value[key] = Number.isFinite(value) ? value : 0
  }

  function getAnomalyUtilizationRate(slot: number): number {
    const owner = ownerKeyOf(slot)
    const override = owner ? anomalyUtilizationRates.value[owner] : undefined
    if (typeof override === 'number' && Number.isFinite(override)) {
      return Math.max(0, Math.min(1, override))
    }
    return 1
  }

  function setAnomalyUtilizationRate(slot: number, rate: number) {
    const owner = ownerKeyOf(slot)
    if (!owner) return
    anomalyUtilizationRates.value[owner] = Math.max(0, Math.min(1, Number.isFinite(rate) ? rate : 1))
  }

  /** 开局空窗（秒）；缺省 0 = 从 t=0 就有异常（旧行为） */
  function getAnomalyOpeningGapSeconds(): number {
    const v = anomalyOpeningGapSeconds.value
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0
  }

  function setAnomalyOpeningGapSeconds(seconds: number) {
    anomalyOpeningGapSeconds.value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  }

  function getAnomalySettlementShare(element: string, slot: number): number | null {
    const owner = ownerKeyOf(slot)
    const value = owner ? anomalySettlementShares.value[`${element}:${owner}`] : undefined
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null
  }

  function setAnomalySettlementShare(element: string, slot: number, share: number) {
    const owner = ownerKeyOf(slot)
    if (!owner) return
    anomalySettlementShares.value[`${element}:${owner}`] = clampRatio(share)
  }




  function isTeammateBuffEnabled(buffId: string): boolean {
    return teammateBuffEnabledOf(teammateBuffSelections.value, buffId)
  }

  function getTeammateBuffCoverage(buffId: string): number {
    return teammateBuffCoverageOf(teammateBuffSelections.value, buffId)
  }

  /** 根据队伍配置自动同步队友 buff 的启用状态
   *  规则：队伍中有该角色 + 影画等级 >= buff 所需影画 → 启用
   */
  // teammate-buffs 晚到自动补同步：加载完成时若队伍已就位（存档恢复/预设应用先于 fetch 返回），
  // 重跑一次选择——消除「数据到达时机决定 buff 是否生效」的竞态
  watch(() => catalogStore.teammateBuffsLoaded, loaded => {
    if (loaded) syncTeammateBuffsFromTeam()
  })
  function syncTeammateBuffsFromTeam() {
    const groups = catalogStore.teammateBuffGroups
    if (!groups.length) return
    // 派生口径在模块级纯函数里（可单测）；此处只做「合并进选择表」——
    // 保留用户覆盖率、仅在变化时改 enabled。
    //
    // ★ 2026-10-09 口径变更（用户裁决）：**记忆优先于派生**。
    // 派生值回答「按队伍与影画门槛，应该启用吗」；用户手关过的条若已记进记忆（队伍层或全局层），
    // 它**不再被队伍变化覆盖**（用户原话：「他觉得某个角色玩的不好，就把这个角色某些数值调低，
    // 这个应该持久记忆」）。两层都没有记录 = **临时改动**，照旧被派生值覆盖
    // （用户明示：「如果都没有记忆，那他就是临时修改，被默认值覆盖也无所谓」）。
    // 判定实现 = `memoryPort`（**注入式端口**：独立分析场景不注入 ⇒ 行为与本改动前逐位相同）。
    // 判据：teammateBuffSelection.characterization.test.ts（★ 断言已按本次口径显式改写）
    //       + src/stores/__tests__/configMemory.test.ts（记忆粘性 / 换队隔离 / 记忆关闭时不计入）。
    const teamKey = teamKeyOf(team.value)
    for (const { id, enabled } of deriveTeammateBuffEnabled(team.value, groups, aid => catalogStore.getAgent(aid))) {
      const current = teammateBuffSelections.value[id]
      const effective = memoryPort?.()?.resolveEnabled(teamKey, id) ?? enabled
      if (!current) {
        teammateBuffSelections.value[id] = { enabled: effective, coverage: 100 }
      } else if (current.enabled !== effective) {
        current.enabled = effective
      }
    }
  }

  // ========== Actions - 敌人 ==========

  function setEnemy(patch: Partial<EnemyConfig>) {
    Object.assign(enemy.value, patch)
    memoryPort?.()?.recordEnemy(enemy.value)
  }

  function setResistance(kind: 'damage' | 'stun' | 'anomaly', element: StandardEnemyDebuffElement, value: number) {
    const key = kind === 'damage' ? 'damageResistances' : kind === 'stun' ? 'stunResistances' : 'anomalyResistances'
    enemy.value[key][element] = value
    memoryPort?.()?.recordEnemy(enemy.value)
  }

  /**
   * 当前应用的 Boss 预设（仅内存态，用于 UI 高亮 + 计算器弹刀反推/喧响赠礼；不随 enemy 持久化）。
   * 只存输入（预设原值）；生效弹刀数是派生值，见下方 `bossParryTotals`。
   */
  const appliedBoss = ref<AppliedBossPreset | null>(null)

  /**
   * 反制支援（Counter Assist）整组替换控制技（紫光技）——**承接槽位**，-1 = 不替换。
   *
   * 判据全部来自数据层登记表 `src/data/counterAssists.ts`（无 agentId 分支）：
   * - 预设必须声明 `counterAssistGroups`（该 Boss 有控制技）；
   * - 开关 `boss.counterAssistReplace`（缺省 **1 = 开**，用户口径 2026-09-12「Boss 卡勾选，自动默认开」）；
   * - 队内有声明反制支援招式的角色；`boss.counterAssistSlot` 可指定槽位（-1 = 自动取首个有的角色，
   *   指定的槽位没有该招式则回退自动——避免"选了个没这招的人"静默失效）。
   */
  const counterAssistSlot = computed<number>(() => {
    const groups = appliedBoss.value?.counterAssistGroups ?? []
    if (groups.length === 0) return -1
    if (getMechanicSetting('boss.counterAssistReplace', 1) === 0) return -1
    const capable = (slot: number) => !!counterAssistOf(team.value[slot]?.agentId)
    const pinned = Math.floor(getMechanicSetting('boss.counterAssistSlot', -1))
    if (pinned >= 0 && capable(pinned)) return pinned
    for (let i = 0; i < team.value.length; i++) if (capable(i)) return i
    return -1
  })

  /**
   * Boss 弹刀反推的三项**生效**总数（引擎 `boss` 输入契约；引擎、弹刀反推读数、联合策略弹刀下限、Boss 卡同源）。
   * 控制技组（`counterAssistGroups`，逐组记招架段数）在无替换时按「每组 1 次正常弹刀（头段招架 + 完美反制的
   * 支援突击）+ 段数−1 次无突击弹刀」**并入**强制弹刀总数；被反制支援整组化解时不并入（= 当初就没录这些弹刀，无需反扣）。
   * 派生值只算不存（r708）：此前由 sync watcher 写回 `appliedBoss.parryTotal`，同一字段在折算前后含义不同。
   */
  const bossParryTotals = computed<BossParryTotals>(() => {
    const applied = appliedBoss.value
    if (!applied) return { parryTotal: 0, parryNoFollowUpTotal: 0, parryDecibelOnlyTotal: 0 }
    const folded = counterAssistSlot.value >= 0 ? [] : (applied.counterAssistGroups ?? [])
    return {
      parryTotal: applied.presetParryTotal + folded.length,
      parryNoFollowUpTotal: applied.presetParryNoFollowUpTotal
        + folded.reduce((sum, segs) => sum + Math.max(0, Math.floor(segs) - 1), 0),
      parryDecibelOnlyTotal: applied.parryDecibelOnlyTotal ?? 0,
    }
  })

  /**
   * 用户编辑控制技组（Boss 卡）：对导入默认值不满意可改逐组段数/组数（引擎与折算全读
   * `appliedBoss.counterAssistGroups` 活引用，改这里 = 全链生效）。约束：组 ≤8、每组段数 1~12；
   * 空数组 = 清除（该 Boss 按无控制技处理）。
   * 重新应用 Boss 即回落预设默认值（编辑只活在 appliedBoss，不落预设静态数据）。
   */
  function setCounterAssistGroups(groups: number[]) {
    const applied = appliedBoss.value
    if (!applied) return
    const clean = groups.slice(0, 8).map(g => Math.min(12, Math.max(1, Math.floor(g) || 1)))
    applied.counterAssistGroups = clean.length > 0 ? clean : undefined
  }

  // ========== 独立场景出生态（initialState，2026-10-01 arena-C r369）==========
  // 写在这里是刻意的：全部 state ref 已声明，依赖 state 的 watcher 一个都还没注册（上方唯一的 watch 只看目录加载）。
  // 出生之后再逐键写入（「朴素注水」）会被 watcher 当成用户改动：副词条设置 watcher（pre-flush）下一拍把三个槽的
  // 配装重刷成推荐值，队友 buff watcher（sync）按队伍改写已有选择——场景就不再等于源现场。
  // 判据：analysisScenario.test.ts「出生态 = 源现场」及其反例。新增 state ref 必须登记进下表，未登记的键直接抛错。
  if (initialState) {
    const stateRefs: Record<string, { value: unknown }> = {
      team, globalBuffs, teammateBuffSelections, teammateBuffManualCoverages, wEngineEffectCoverages, discEffectCoverages,
      // 2026-10-18：新增 state ref 必须同步登记（分析场景按 `$state` 键整体克隆，缺一项就抛
      // 「initialState 含未登记的 state 键」）。这是「新增 state 忘了登记」的响亮失败点，别改成静默跳过。
      subStatAllocationManual,
      resourceUtilization, mechanicSettings, teamMechanicSettings, anomalyUtilizationRates, anomalyOpeningGapSeconds, anomalySettlementShares,
      enemy, comboAlignOverrides, stunAxes, stunAxisPlans, useStunAxis, autoYidhariAxis,
      interactionsLocked, timeWeightStrategy, appliedBoss,
    }
    for (const [key, value] of Object.entries(initialState)) {
      const target = stateRefs[key]
      if (!target) throw new Error(`createConfigModel: initialState 含未登记的 state 键「${key}」（新增 state ref 须登记进出生态键表）`)
      target.value = value
    }
  } else {
    // 新建页面 store 时，在任何计算或默认配装开始前应用记忆；独立场景没有端口。
    const port = memoryPort?.()
    if (port) applyRememberedOverrides(port)
  }

  /**
   * 一键应用 Boss 预设：填充血量/失衡值/防御/等级/危局异常系数/失衡易伤/失衡时间 + 三张抗性表
   * + 默认值（战斗时间 180s/秽盾/能量盾/无敌时间）。
   * 无敌时间：preset.defaults.invincibleTime 有值即填（如 叶释渊 24s），缺省 0；
   * 快支不动：快支是角色侧与 Boss 无关。
   * 弹刀反推：defaults.parryTotal > 0（如 叶释渊 13）时自动勾选「失衡次数四舍五入」
   * （guarantee.stun）——计算器据此按当前队伍反推击破位弹刀、主C 拿剩余（core/parrySplit.ts）。
   *
   * 防御直接消费 defenseExact 原始浮点；defense 只是展示取整，旧手工测试桩缺 exact 时才回退。
   */
  function applyBossPreset(preset: { id: string }, phase: {
    phaseId: string
    hp: number
    stunValue: number
    defense: number
    defenseExact?: number
    level: number
    bossAnomalyCoeff: number
    damageResistances: ResistanceTable
    stunResistances: ResistanceTable
    anomalyResistances: ResistanceTable
    weakness?: string[]
  }, monster: {
    stunVuln: number
    stunTime: number
  }, defaults: BossPresetDefaults) {
    setEnemy({
      hp: Math.round(phase.hp),
      stunValue: Math.round(phase.stunValue * 100) / 100,
      defense: phase.defenseExact ?? phase.defense,
      level: phase.level,
      bossAnomalyCoeff: phase.bossAnomalyCoeff,
      stunVuln: monster.stunVuln,
      stunTime: monster.stunTime,
      battleTime: defaults.battleTime,
      shieldCount: defaults.shieldCount,
      energyShield: defaults.energyShield,
      invincibleTime: defaults.invincibleTime ?? 0,
      damageResistances: { ...phase.damageResistances },
      stunResistances: { ...phase.stunResistances },
      anomalyResistances: { ...phase.anomalyResistances },
      bossStunGift: Math.round((defaults.stunGiftRatio ?? 0) * phase.stunValue),
      weakness: [...(phase.weakness ?? [])],
    })
    // 声明了默认弹刀总数（正常/不带支援突击/只喧响）**或控制技组**的 Boss → 自动勾选「失衡次数四舍五入」
    // （弹刀反推的开关；用户可手动取消）。控制技组无替换时会并入弹刀总数，故也算弹刀来源；
    // 整组被反制支援化解时折算后总数可能归零 → parrySplitActive 自然为假，勾选无害。
    const groups = defaults.counterAssistGroups ?? []
    /**
     * ⚠ **2026-11-03 用户裁决：不再自动勾选「失衡次数四舍五入」**。
     * 「4 失衡不是下限，甚至不能作为一个指引目标」⇒ 应用 Boss 预设只落**事实**（无敌/秽盾/弹刀声明），
     * 不替用户打开任何「目标次数」开关。普通弹刀走 store 输入（手填或 interaction-optimum 策略）。
     */
    void groups
    appliedBoss.value = {
      presetId: preset.id,
      phaseId: phase.phaseId,
      at: Date.now(),
      presetParryTotal: defaults.parryTotal ?? 0,
      presetParryNoFollowUpTotal: defaults.parryNoFollowUpTotal ?? 0,
      parryDecibelOnlyTotal: defaults.parryDecibelOnlyTotal,
      xParryTotal: defaults.xParryTotal,
      decibelGift: defaults.decibelGift,
      counterAssistGroups: groups.length > 0 ? [...groups] : undefined,
    }
  }

  function clearBossPreset() {
    appliedBoss.value = null
  }

  /**
   * 回到「自由训练模式木桩」= 产品默认敌人（分析页把木桩当可选怪物，见 `data/trainingDummy`）。
   *
   * 为什么不走 `applyBossPreset`：木桩不是实际 Boss 预设，这里要直接落完整产品默认敌人并清 appliedBoss；
   * 木桩 phase 的 defense=953 仅展示，defaultEnemy 与 defenseExact 都是 952.8。
   * 两条入口逐字段相同（判据 `data/__tests__/trainingDummyBoss.test.ts`）。
   */
  function applyDefaultEnemy() {
    enemy.value = defaultEnemy()
    appliedBoss.value = null
  }

  // 有效时间 = 战斗时间 − 无敌时间。单一来源 core/effectiveTime#effectiveBattleTime（CC-216：原写死 180，不读 battleTime）
  const effectiveTime = computed(() => effectiveBattleTime(enemy.value))

  // ========== 初始化 ==========

  // store 生命周期内只自动填一次；不是页面局部标志，因此 retry/remount 不会重置。
  // 首次队伍写入即永久让路（含直接恢复 team / 改完又清空），不以「当前有无 agentId」猜测用户意图。
  // 只观察第一次写入，随后停止，避免给正常配置与场景求值增加深监听开销；不进入计算用 $state。
  let defaultTeamInitialized = false
  let defaultTeamPristine = true
  const stopDefaultTeamTracking = watch(team, () => {
    defaultTeamPristine = false
    stopDefaultTeamTracking()
  }, { deep: true, flush: 'sync' })

  // @fact ui:startup/默认队伍自动初始化 口径: 完整依赖就绪且队伍从未被改动时仅自动初始化一次；延迟推荐、重试与重挂载不得覆写已有编辑 | 据 用户任务@2026-09-28·复核@2026-09-30 | 验 src/composables/__tests__/calculatorStartup.test.ts | 锚 src/stores/config.ts#initDefaultTeam | 信 确认
  // ⟳复核: 增加配置恢复或启动入口时复核延迟编辑与清空队伍哨兵 | 到期 2026-12-31
  /** 返回是否填入默认队伍；false 也可能表示保留用户配置，不代表加载失败。 */
  function initDefaultTeam(): boolean {
    if (defaultTeamInitialized || !defaultTeamPristine) return false
    if (!catalogStore.ready || !catalogStore.teammateBuffsReady || !catalogStore.buildRecsLoaded) return false
    const agents = catalogStore.displayAgents.filter(a => !a.hidden)
    if (agents.length < 3) return false

    defaultTeamInitialized = true
    stopDefaultTeamTracking()
    // 自动选择前3个角色作为默认队伍，保留原来的配装和同步顺序。
    for (let i = 0; i < 3; i++) {
      setAgent(i, agents[i].id)
    }
    // 初始化后同步一次队友 buff，再按完整队伍重刷推荐配置
    syncTeammateBuffsFromTeam()
    for (let i = 0; i < team.value.length; i++) {
      applyBuildRecommendationForSlot(i)
    }
    return true
  }

  /** 一键套用预设队伍（按槽位 0/1/2 的 agentId）。
   *  批量模式：defer 掉 setAgent 内的同步/推荐（各跑一遍配装推荐），
   *  换完三人后统一 sync + 推荐一次，与手动逐个换的总计算量一致。 */
  function applyTeamPreset(agentIds: [string, string, string]) {
    // 配装推荐没加载就套预设 = **静默留在 setAgent 兜底盘上**（34200 荆棘玫瑰，2件套防御+16%），
    // 主C穿防御套还能跑完、数字还自洽——2026-09-07 探针就这么算了一整轮归档伤害才被发现。
    // 这里必须炸：调用方（预设按钮/部署/teamTimeline）都在启动流程之后，正常路径不可能没加载。
    if (!catalogStore.buildRecsLoaded) {
      throw new Error(
        'applyTeamPreset: 配装推荐数据未加载（buildRecsLoaded=false），套完会静默留在兜底防御套上。'
        + ' 调用方必须先 `await catalogStore.loadBuildRecommendations()`（App 在 CalculatorView 启动时加载；测试/探针自行 await）。',
      )
    }
    for (let i = 0; i < 3; i++) {
      setAgent(i, agentIds[i], { defer: true })
    }
    syncTeammateBuffsFromTeam()
    for (let i = 0; i < 3; i++) {
      applyBuildRecommendationForSlot(i)
    }
  }

  // 监听队伍变化，自动同步队友 buff 启用状态。
  // **flush: 'sync'（2026-09-23 修）**：旧的默认 pre-flush 要等下一个 tick 才同步，而批量路径（队伍对比最优加金 /
  // 难度曲线 / 命座边际）都是「setCinemaLevel → 同一 tick 内读 teamTotalDamage」——读到的是**改命座前**的 buff 选择。
  // 实测：最优加金贪心全程看不到队友命座 buff（般琉卢 12 金选了「般岳 1–4 命」55.7M，正确应为三人各 2 命 81.1M）；
  // 全库 624 场景中 41 个命座 6 场景偏低 1–40%。sync 后 sync 自己只写 teammateBuffSelections，不写 team ⇒ 无回环。
  // 源 = 派生函数读取的全部字段（`TEAMMATE_BUFF_INPUT_KEYS` 单一事实源），不手写子集。
  watch(
    () => team.value.map(c => TEAMMATE_BUFF_INPUT_KEYS.map(k => c[k])),
    () => {
      syncTeammateBuffsFromTeam()
    },
    { deep: true, flush: 'sync' }
  )

  // 监听队友 buff 数据加载完成，同步一次
  watch(
    () => catalogStore.teammateBuffGroups.length,
    (len) => {
      if (len > 0) syncTeammateBuffsFromTeam()
    }
  )

  /**
   * 监听副词条预算设置（单属性上限 / 总步数档）变化，重算默认分配。
   *
   * ⚠ **只重算「自动分配」的槽位，不碰用户手改过的**（2026-10-18，用户裁决「不是说什么时候都开，
   * 改了就用」）：修前这里对 3 个槽位无条件调 `applyBuildRecommendationForSlot`，会把
   * 用户手填的 `subStatAllocation` **整份覆盖**——实测「手改成 暴击3/攻击20」后把上限从 20 调到 15，
   * 分配被重置成 `{critRate:6,critDmg:15,atkPct:15,penFlat:7}`，用户看不到任何提示。
   * 这正是「B 档（估算级）自动逻辑静默替用户改配置」的形态（见 ENGINE_PIPELINE_GUIDE §4 坑 53）。
   *
   * 判定 = `subStatAllocationManual`（按槽位记的用户手改标记，由 `setSubStatCount` 置位、
   * `applyBuildRecommendationForSlot` 清除）。未标记 = 仍是自动分配 ⇒ 跟随预算重算。
   */
  watch(
    () => SUBSTAT_BUDGET_SETTINGS.map(id => mechanicSettings.value[id]),
    () => {
      for (let i = 0; i < 3; i++) {
        if (!team.value[i]?.agentId) continue
        if (subStatAllocationManual.value[i]) continue
        applyBuildRecommendationForSlot(i)
      }
    },
  )

  return {
    // state
    team,
    globalBuffs,
    teammateBuffSelections,
    /** 队友 buff 覆盖率手调记录（buffId -> 0-100）：自动折算的「手调优先」判据，见其声明处注释 */
    teammateBuffManualCoverages,
    wEngineEffectCoverages,
    discEffectCoverages,
    /** 按槽位的「副词条被手改过」标记（true ⇒ 改预算设置不覆盖；见 setSubStatCount / watcher） */
    subStatAllocationManual,
    resourceUtilization,
    mechanicSettings,
    teamMechanicSettings,
    anomalyUtilizationRates,
    anomalyOpeningGapSeconds,
    anomalySettlementShares,
    enemy,
    // computed
    usedAgentIds,
    effectiveTime,
    // actions
    getAgent,
    getWEngine,
    setAgent,
    setCinemaLevel,
    setPotentialLevel,
    setPotentialEnabled,
    setWEngine,
    setWEngineModLevel,
    setFourPieceSet,
    setTwoPieceSet,
    setThirdTwoPieceSet,
    setMainStat,
    setSubStatCount,
    setSubStatAllocation,
    // 动作次数统一入口（新角色走这个，不必再加命名 setter）
    setActionCount,
    getDefaultBasicAttackTimeWeight,
    applyBuildRecommendationForSlot,
    comboAlignOverrides,
    getComboAlignOverride,
    setComboAlignOverride,
    clearComboAlignOverrides,
    getComboAlignState,
    setComboAlignState,
    addGlobalBuff,
    removeGlobalBuff,
    updateGlobalBuff,
    toggleTeammateBuff,
    setTeammateBuffCoverage,
    setWEngineEffectCoverage,
    setUserWEngineEffectCoverage,
    mergeWEngineEffectCoverageAuto,
    mergeDiscEffectCoverageAuto,
    setDiscEffectCoverage,
    setUserDiscEffectCoverage,
    getDiscEffectCoverage,
    getResourceUtilization,
    resourceUtilizationOf,
    setResourceUtilization,
    setUserResourceUtilization,
    resetResourceUtilization,
    resetUserResourceUtilization,
    getMechanicSetting,
    setMechanicSetting,
    setUserMechanicSetting,
    stunAxes,
    stunAxisPlans,
    useStunAxis,
    getAxisState,
    setAxisState,
    applyStunAxisPreset,
    autoYidhariAxis,
    interactionsLocked,
    timeWeightStrategy,
    setTimeWeightStrategy,
    getTeamMechanicSetting,
    setTeamMechanicSetting,
    getAnomalyUtilizationRate,
    setAnomalyUtilizationRate,
    getAnomalyOpeningGapSeconds,
    setAnomalyOpeningGapSeconds,
    getAnomalySettlementShare,
    setAnomalySettlementShare,
    isTeammateBuffEnabled,
    getTeammateBuffCoverage,
    syncTeammateBuffsFromTeam,
    /** 记忆在配置上生效（导入记忆/加载具名槽/恢复出厂后调用；只重刷队友 buff 选择表） */
    applyMemoryReset,
    setEnemy,
    setResistance,
    appliedBoss,
    applyBossPreset,
    clearBossPreset,
    applyDefaultEnemy,
    /** 反制支援整组替换控制技：承接槽位（-1 = 不替换）。UI 与引擎同源判据。 */
    counterAssistSlot,
    /** Boss 弹刀反推的三项生效总数（控制技组折算后 = 引擎 `boss` 输入契约） */
    bossParryTotals,
    /** Boss 控制技组用户可编辑（默认来自预设；改后即时重折算，重新应用 Boss 回落默认） */
    setCounterAssistGroups,
    initDefaultTeam,
    applyTeamPreset,
  }
}

export type ConfigModel = UnwrapRef<ReturnType<typeof createConfigModel>>

/**
 * 求值入口收的配置（CC-343 S5，2026-10-02 arena-E）：model 全部成员 + `$state`（state ref 的响应式视图，
 * calcOutputMemo 的 memo 键读它）。UI store 与独立场景（analysisScenario）的 config 都满足；
 * **不含** Pinia 的 `$patch` / `$subscribe` / `$reset` / `$onAction`。
 * 只读写 model 成员的管线 / 分析器函数收 `ConfigModel` 即可，不必要求 `$state`。
 */
export type EvalConfig = ConfigModel & { readonly $state: ReturnType<typeof useConfigStore>['$state'] }

/**
 * UI Adapter；批量场景直接实例化 Model，不创建或替换全局 Pinia。
 * UI store = Model + **UI 会话效果**（CC-349）。会话效果只装在这里、**不进** `createConfigModel`：
 * 独立场景（analysisScenario / CC-343）会在 `await yieldNow()` 间隙反复换队，场景模型若也挂这类 watcher，
 * 预填会在批量求值中途按调度时序写进场景 ⇒ 分析结果依赖时序。
 */
export const useConfigStore = defineStore('config', () => {
  // 用户记忆端口（2026-10-09）：UI store 注入；独立分析场景不注入 ⇒ 场景内无记忆、行为不变。
  // 经 getter 惰性取 store：`useMemoryStore()` 在 pinia 激活后调用（本函数体内），且避免模块级循环导入。
  const memory = useMemoryStore()
  const model = createConfigModel(useCatalogStore(), undefined, () => memory.port())
  installUiSessionEffects(model)
  return model
})

/**
 * 通用自动轴命中的预设**变化**时，按预设 `guarantee` 预填「保底目标」（只写预设声明的键，不清除用户手勾）。
 * 原住 TeamConfigPage（`watch(autoPreset)`）⇒ 只在配装页挂载期间生效：别页换队 / 档案部署时不预填，
 * 同一队伍的 guarantee.* 取决于用户走过哪些页。非 immediate：建 store 时不触发；默认页即配装页，
 * 故启动时默认队伍写入触发与否与旧口径一致。判据：`src/stores/__tests__/autoAxisGuaranteePrefill.test.ts`。
 */
function installUiSessionEffects(model: ReturnType<typeof createConfigModel>): void {
  watch(
    () => autoStunAxisPresetOf({ autoYidhariAxis: model.autoYidhariAxis.value, team: model.team.value }, AUTO_AXIS_PRESET_HINTS),
    (p) => prefillPresetGuarantee(model, p),
  )
}

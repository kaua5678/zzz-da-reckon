/**
 * 人工记录板操作台存档：正式点只读，新点与派生点写入独立本机 copies。
 * v3 baseRef 导入先完整验证，任何失败都不改变 points 或 localStorage。
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  cloneBoardPoint,
  normalizeBoardState,
  serializeBoard,
  type BoardEvaluation,
  type BoardPoint,
  type BoardState,
  type ScenarioProvenance,
  BOARD_SCHEMA_VERSION,
} from '@/composables/manualBoard'
import { MANUAL_BOARD_POINTS } from '@/data/manualBoardData'
import { cloneConfigState } from '@/composables/analysisScenario'
import type { PointScene } from '@/types/configDelta'
import { TOTAL_KEY } from '@/composables/freeCompare/metrics'
import { applyOverridesToState } from '@/composables/pointOverride'
import {
  cloneVersionScenarioLine,
  normalizeVersionScenarioLines,
  type VersionScenarioLineConfig,
} from '@/composables/versionScenarioLineConfig'

/** 本机覆盖键（只读数据源；改键名 = 旧覆盖失效） */
export const MANUAL_BOARD_KEY = 'zzz-manual-board:v3'
export const LEGACY_MANUAL_BOARD_KEY = 'zzz-manual-board:v1'
/** 用户从工坊显式生成的副本；与覆盖分离，避免一份副本吞掉整张正式图。 */
export const MANUAL_BOARD_COPY_KEY = 'zzz-manual-board:axis-copies:v3'
export const LEGACY_MANUAL_BOARD_COPY_KEY = 'zzz-manual-board:axis-copies:v1'

export interface SaveWorkbenchPointInput {
  scene: PointScene
  evaluation: BoardEvaluation
  provenance: ScenarioProvenance
  label?: string
}
export interface SaveDerivedPointInput extends SaveWorkbenchPointInput {
  sceneTarget?: 'pool' | 'both'
}

function readPoints(key: string): BoardPoint[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    return normalizeBoardState(JSON.parse(raw)).points
  } catch {
    return []
  }
}

function readMigratedPoints(key: string, legacyKey: string): BoardPoint[] {
  try {
    if (localStorage.getItem(key) !== null) return readPoints(key)
  } catch { return [] }
  return readPoints(legacyKey)
}

/** 版本线跟随实际持有它的 v3 键迁移；旧键没有该字段时返回空，不改写旧数据。 */
function readVersionLines(): VersionScenarioLineConfig[] {
  for (const key of [MANUAL_BOARD_KEY, MANUAL_BOARD_COPY_KEY, LEGACY_MANUAL_BOARD_KEY, LEGACY_MANUAL_BOARD_COPY_KEY]) {
    try {
      const text = localStorage.getItem(key)
      if (!text) continue
      const raw = JSON.parse(text) as { versionLines?: unknown }
      if (Array.isArray(raw.versionLines)) return normalizeVersionScenarioLines(raw.versionLines)
    } catch { /* 损坏记录仍由既有 points 导入路径报告；启动读取保持既有容错。 */ }
  }
  return []
}

export const useManualBoardStore = defineStore('manualBoard', () => {
  const seed = computed<BoardPoint[]>(() => normalizeBoardState({ points: MANUAL_BOARD_POINTS }).points)
  const override = ref<BoardPoint[]>(readMigratedPoints(MANUAL_BOARD_KEY, LEGACY_MANUAL_BOARD_KEY))
  const copies = ref<BoardPoint[]>(readMigratedPoints(MANUAL_BOARD_COPY_KEY, LEGACY_MANUAL_BOARD_COPY_KEY))
  const versionLines = ref<VersionScenarioLineConfig[]>(readVersionLines())
  const basePoints = computed<BoardPoint[]>(() => (override.value.length > 0 ? override.value : seed.value))
  /** 正式 / 覆盖数据之后追加用户副本，原图、筛选、表格与支配关系共用这一份集合。 */
  const points = computed<BoardPoint[]>(() => [...basePoints.value, ...copies.value])
  const source = computed<'seed' | 'override'>(() => override.value.length > 0 ? 'override' : 'seed')
  const count = computed(() => points.value.length)
  const copyCount = computed(() => copies.value.length)

  /** 保存副本后请求原图聚焦；页面选中并切到轴视图后清除。 */
  const focusPointId = ref('')

  function pointById(id: string): BoardPoint | undefined {
    return points.value.find(p => p.id === id)
  }

  function hasOverrideStorage(): boolean {
    if (override.value.length > 0) return true
    try { return localStorage.getItem(MANUAL_BOARD_KEY) !== null } catch { return false }
  }

  function persistCopies(next: BoardPoint[]): void {
    const state: BoardState = hasOverrideStorage()
      ? { schemaVersion: BOARD_SCHEMA_VERSION, points: next }
      : { schemaVersion: BOARD_SCHEMA_VERSION, points: next, versionLines: versionLines.value.map(cloneVersionScenarioLine) }
    const serialized = serializeBoard(state)
    localStorage.setItem(MANUAL_BOARD_COPY_KEY, serialized)
    copies.value = next
  }

  /** 单键写入：quota 抛错时版本线引用与另一份 v3 键均不变。 */
  function persistVersionLines(next: VersionScenarioLineConfig[]): void {
    const normalized = normalizeVersionScenarioLines(next)
    if (normalized.length !== next.length) throw new Error('版本持续线存在无效或重复 id，未保存')
    const state: BoardState = hasOverrideStorage()
      ? { schemaVersion: BOARD_SCHEMA_VERSION, points: override.value, versionLines: normalized }
      : { schemaVersion: BOARD_SCHEMA_VERSION, points: copies.value, versionLines: normalized }
    const key = hasOverrideStorage() ? MANUAL_BOARD_KEY : MANUAL_BOARD_COPY_KEY
    localStorage.setItem(key, serializeBoard(state))
    versionLines.value = normalized
  }

  function saveVersionLine(input: VersionScenarioLineConfig): VersionScenarioLineConfig {
    const normalized = normalizeVersionScenarioLines([input])
    const line = normalized[0]
    if (!line) throw new Error('版本持续线缺少 id 或锚角色，未保存')
    persistVersionLines([...versionLines.value.filter(row => row.id !== line.id), line])
    return cloneVersionScenarioLine(line)
  }

  function removeVersionLine(id: string): void {
    persistVersionLines(versionLines.value.filter(line => line.id !== id))
  }

  function teamOf(scene: PointScene): Array<{ agentId: string }> {
    const team = (scene.delta.team ?? scene.base.team) as unknown
    if (!Array.isArray(team) || team.length !== 3 || team.some(member => typeof member?.agentId !== 'string' || !member.agentId)) {
      throw new Error('操作台存档需要完整三人队伍')
    }
    return team as Array<{ agentId: string }>
  }

  function validDps(evaluation: BoardEvaluation): number {
    const dps = evaluation.metrics[TOTAL_KEY]
    if (!Number.isFinite(dps) || dps < 0) throw new Error('求值 DPS 无效，未保存')
    return dps
  }

  function savePoint(input: SaveWorkbenchPointInput): BoardPoint {
    const team = teamOf(input.scene)
    const id = `workbench-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`
    const scene = cloneConfigState(input.scene)
    const point: BoardPoint = {
      id,
      scenarioId: `scenario:${id}`,
      mainAgentId: team[0]!.agentId,
      teammates: team.slice(1).map(member => member.agentId),
      versionNodeId: '',
      label: input.label?.trim() || `${team[0]!.agentId} 队 · ${new Date().toLocaleString()}`,
      dps: validDps(input.evaluation),
      dpsDeviation: 0,
      scene,
      poolScene: cloneConfigState(scene),
      evaluation: cloneConfigState(input.evaluation),
      provenance: cloneConfigState(input.provenance),
      params: [],
      adjustments: [],
      derivedFrom: null,
      note: input.evaluation.environmentSummary,
      createdAt: new Date().toISOString().slice(0, 10),
      dpsSource: 'engine',
    }
    persistCopies([...copies.value, point])
    focusPointId.value = id
    return point
  }

  function saveDerived(sourceId: string, input: SaveDerivedPointInput): BoardPoint {
    const source = pointById(sourceId)
    if (!source) throw new Error('找不到原记录点')
    const copy = cloneBoardPoint(source)
    const sequence = copies.value.filter(point => point.derivedFrom === sourceId).length + 1
    copy.id = `${sourceId}-derived-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`
    copy.scenarioId = `scenario:${copy.id}`
    copy.label = input.label?.trim() || `${source.label} · 对照 ${sequence}`
    copy.scene = input.sceneTarget === 'pool' && source.scene ? cloneConfigState(source.scene) : cloneConfigState(input.scene)
    copy.poolScene = cloneConfigState(input.scene)
    copy.evaluation = cloneConfigState(input.evaluation)
    copy.provenance = cloneConfigState(input.provenance)
    copy.dps = validDps(input.evaluation)
    copy.dpsDeviation = 0
    copy.derivedFrom = sourceId
    copy.createdAt = new Date().toISOString().slice(0, 10)
    copy.dpsSource = 'engine'
    copy.note = input.evaluation.environmentSummary
    delete copy.stunProfile
    persistCopies([...copies.value, copy])
    focusPointId.value = copy.id
    return copy
  }

  function updateEvaluation(id: string, evaluation: BoardEvaluation): void {
    validDps(evaluation)
    const next = copies.value.map(point => point.id === id
      ? { ...point, dps: evaluation.metrics[TOTAL_KEY], evaluation: cloneConfigState(evaluation) }
      : point)
    if (!next.some(point => point.id === id)) throw new Error('只有本机操作台副本可更新求值')
    persistCopies(next)
  }

  function exportBoard(): string {
    return serializeBoard({
      schemaVersion: BOARD_SCHEMA_VERSION,
      points: points.value,
      ...(versionLines.value.length > 0 ? { versionLines: versionLines.value.map(cloneVersionScenarioLine) } : {}),
    })
  }

  function importBoard(text: string): { count: number } {
    const raw = JSON.parse(text) as Record<string, unknown>
    if (![1, 2, 3].includes(Number(raw.schemaVersion))) throw new Error('不支持的记录板 schema 版本')
    if (raw.schemaVersion === 3 && (!raw.bases || typeof raw.bases !== 'object' || Array.isArray(raw.bases))) throw new Error('schema v3 缺少 bases')
    if (!Array.isArray(raw.points)) throw new Error('记录板缺少 points')
    const rawVersionLines = raw.versionLines
    if (rawVersionLines !== undefined && !Array.isArray(rawVersionLines)) throw new Error('versionLines 必须是数组')
    if (raw.schemaVersion === 3) {
      const bases = raw.bases as Record<string, unknown>
      for (const item of raw.points) {
        if (!item || typeof item !== 'object') throw new Error('记录板存在无效点位，未导入')
        for (const key of ['scene', 'poolScene'] as const) {
          const scene = (item as Record<string, unknown>)[key]
          if (scene === undefined) continue
          if (!scene || typeof scene !== 'object' || Array.isArray(scene)) throw new Error(`${key} 不是 baseRef 引用`)
          const ref = (scene as Record<string, unknown>).baseRef
          const delta = (scene as Record<string, unknown>).delta
          if (typeof ref !== 'string' || !bases[ref] || typeof bases[ref] !== 'object' || !delta || typeof delta !== 'object' || Array.isArray(delta)) {
            throw new Error(`${key} 引用了不存在的 baseRef`)
          }
        }
      }
    }
    const next = normalizeBoardState(raw)
    if (next.points.length !== raw.points.length) throw new Error('记录板存在无效点位，未导入')
    if (Array.isArray(rawVersionLines) && rawVersionLines.length !== (next.versionLines ?? []).length) {
      throw new Error('版本持续线存在无效或重复 id，未导入')
    }
    for (const point of next.points) {
      for (const override of point.provenance?.overrides ?? []) {
        const state: Record<string, unknown> = {}
        const result = applyOverridesToState(state, [override])
        if (result.applied !== 1 || result.skipped.length > 0) throw new Error(`覆盖路径不受支持：${override.path}`)
      }
    }
    for (const line of next.versionLines ?? []) {
      const scenarios = [
        line.base?.scenario,
        ...Object.values(line.overrides).flatMap(override => override.kind === 'scenario' ? [override.scenario] : []),
      ]
      for (const scenario of scenarios) {
        for (const override of scenario?.overrides ?? []) {
          const result = applyOverridesToState({}, [override])
          if (result.applied !== 1 || result.skipped.length > 0) throw new Error(`持续线覆盖路径不受支持：${override.path}`)
        }
      }
    }
    const serialized = serializeBoard(next)
    localStorage.setItem(MANUAL_BOARD_KEY, serialized)
    localStorage.removeItem(MANUAL_BOARD_COPY_KEY)
    override.value = next.points
    copies.value = []
    versionLines.value = (next.versionLines ?? []).map(cloneVersionScenarioLine)
    return { count: next.points.length }
  }


  return {
    points, count, copyCount, pointById, source, versionLines,
    focusPointId,
    savePoint, saveDerived, updateEvaluation, saveVersionLine, removeVersionLine, exportBoard, importBoard,
  }
})

export type { BoardState }

export type ManualBoardStore = ReturnType<typeof useManualBoardStore> & {
  /** 送到工坊时写入实例，记录此次移交的来源点位。 */
  workshopSourceId?: BoardPoint['id']
}

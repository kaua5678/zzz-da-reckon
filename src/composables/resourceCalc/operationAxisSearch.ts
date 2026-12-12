import { computed, isRef, type ComputedRef } from 'vue'
import type { EvalConfig } from '@/stores/config'
import { teamMechanicSlots } from '@/mechanics/registry'
import type { OperationAxisSearch } from '@/mechanics/types'

type SettingOverrides = Readonly<Record<string, number>>
type DamageReadable = { teamTotalDamage: { value: number } }

interface AxisSearchSpec extends OperationAxisSearch {
  defaultValue: number
}

function searchSpecsOf(configStore: EvalConfig): AxisSearchSpec[] {
  const seen = new Set<string>()
  const specs: AxisSearchSpec[] = []
  for (const { module } of teamMechanicSlots(configStore.team)) {
    const search = module.operationAxisSearch
    if (!search) continue
    if (seen.has(search.settingKey)) throw new Error(`operationAxisSearch: 重复设置键 ${search.settingKey}`)
    seen.add(search.settingKey)
    if (search.candidates.length === 0 || new Set(search.candidates).size !== search.candidates.length
      || search.candidates.some(value => !Number.isFinite(value))) {
      throw new Error(`operationAxisSearch: ${search.settingKey} 候选必须是非空、有限且不重复的数字`)
    }
    const setting = module.settings?.find(item => item.id === search.settingKey)
    if (!setting) throw new Error(`operationAxisSearch: ${search.settingKey} 未在模块 settings 声明默认值`)
    specs.push({ ...search, defaultValue: setting.default })
  }
  return specs
}

function overrideStore(configStore: EvalConfig, overrides: SettingOverrides): EvalConfig {
  return new Proxy(configStore, {
    get(target, property) {
      if (property === 'getMechanicSetting') {
        return (id: string, fallback: number) => overrides[id] ?? target.getMechanicSetting(id, fallback)
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

function combinationsOf(specs: readonly AxisSearchSpec[]): SettingOverrides[] {
  let combinations: SettingOverrides[] = [{}]
  for (const spec of specs) {
    combinations = combinations.flatMap(base => spec.candidates.map(value => ({ ...base, [spec.settingKey]: value })))
  }
  return combinations
}

function namespaceOf(overrides: SettingOverrides): string {
  return JSON.stringify(Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b)))
}

// @fact engine:操作轴/自动选档 口径: 模块声明的 auto 值不写压力阈值退化；完整比较所有符合手动固定的候选队伍总伤，取最大值，同伤按 candidates 顺序；候选设置覆盖必须进入 calcOutput/fill/damagePool 缓存键 | 据 用户@2026-12-02「缩轴需要自动实现，截断代价太高」·复核@2026-12-04 | 验 src/mechanics/__tests__/yeshuguangAutoAxis.test.ts | 锚 src/composables/resourceCalc/operationAxisSearch.ts#createOperationAxisResourceCalc | 信 确认
// ⟳复核: 若资源计算新增共享/增量缓存或新的 auto 选档器，或第二个角色接入 operationAxisSearch，则用不同候选总伤与缓存命中探针核对 overrides 仍进入 calcOutput/fill/damagePool 键，且 cycle、执行行、伤害池只来自同一中选实例；改按压力阈值退化前须先推翻本条 | 到期 2027-06-30
/**
 * 给资源计算工厂加操作轴反事实选择。手动时只读对应当前档；任一声明为 auto 时才比较所有 eligible 候选。
 * 返回值逐属性委托给被选实例，保证 cycle、执行行、截断和伤害池不会跨候选拼接。
 */
export function createOperationAxisResourceCalc<T extends DamageReadable>(
  configStore: EvalConfig,
  createSingle: (store: EvalConfig, memoNamespace: string) => T,
): T {
  const specs = searchSpecsOf(configStore)
  if (specs.length === 0) return createSingle(configStore, '')
  const candidates = combinationsOf(specs).map(overrides => ({
    overrides,
    calc: createSingle(overrideStore(configStore, overrides), namespaceOf(overrides)),
  }))
  const selected: ComputedRef<T> = computed(() => {
    const current = Object.fromEntries(specs.map(spec => [
      spec.settingKey,
      configStore.getMechanicSetting(spec.settingKey, spec.defaultValue),
    ]))
    const eligible = candidates.filter(candidate => specs.every(spec =>
      current[spec.settingKey] === spec.autoValue || current[spec.settingKey] === candidate.overrides[spec.settingKey],
    ))
    if (eligible.length === 0) {
      throw new Error(`operationAxisSearch: 当前设置没有候选 ${JSON.stringify(current)}`)
    }
    let best = eligible[0]!.calc
    if (eligible.length > 1) {
      let bestDamage = -Infinity
      for (const candidate of eligible) {
        const damage = candidate.calc.teamTotalDamage.value
        if (!Number.isFinite(damage)) throw new Error('operationAxisSearch: 候选队伍总伤必须有限')
        if (damage > bestDamage) {
          bestDamage = damage
          best = candidate.calc
        }
      }
    }
    return best
  })
  const first = candidates[0]!.calc as Record<string, unknown>
  const delegated: Record<string, unknown> = {}
  for (const key of Object.keys(first)) {
    const sample = first[key]
    if (isRef(sample)) {
      delegated[key] = computed(() => {
        const value = (selected.value as Record<string, unknown>)[key]
        return isRef(value) ? value.value : value
      })
    } else if (typeof sample === 'function') {
      delegated[key] = (...args: unknown[]) => {
        const receiver = selected.value as Record<string, unknown>
        return Reflect.apply(receiver[key] as (...args: unknown[]) => unknown, receiver, args)
      }
    } else {
      delegated[key] = sample
    }
  }
  return delegated as T
}

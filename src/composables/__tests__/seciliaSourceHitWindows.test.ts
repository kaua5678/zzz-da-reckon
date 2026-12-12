import { describe, expect, it } from 'vitest'
import { emptyPanel } from '@/core/panel'
import { computePanelPhases } from '@/composables/resourceCalc/panelPhases'
import { useCatalogStore } from '@/stores/catalog'
import { useConfigStore } from '@/stores/config'
import { setupHarness } from '@/test/harness'
import type { AgentTeamPanelEffectInput, SourceCastWindow, SourceHitWindow } from '@/mechanics/types'
import { SECILIA_EX2_MOVE_ID, SECILIA_EX_MOVE_ID } from '@/data/seciliaExMoves'
import {
  SECILIA_ADDITIONAL_STUN_VULN,
  SECILIA_EX1_CRIT_WINDOW_SECONDS,
  SECILIA_EX_STUN_WINDOW_SECONDS,
  SECILIA_SELF_CRIT_DMG,
  SECILIA_TEAM_CRIT_DMG,
  seciliaMechanic,
} from '@/mechanics/agents/secilia'

const SOURCE_SLOT = 2

function hit(moveId: string, lastHitAt: number, currentCombatTime: number, sourceSlot = SOURCE_SLOT): SourceHitWindow {
  return { sourceSlot, moveId, lastHitAt, currentCombatTime }
}

function cast(moveId: string, lastCastAt: number, currentCombatTime: number, sourceSlot = SOURCE_SLOT): SourceCastWindow {
  return { kind: 'cast', sourceSlot, moveId, lastCastAt, currentCombatTime }
}

function applyWindows(windows: readonly SourceHitWindow[] | undefined, targetSlot = 1) {
  const panel = emptyPanel()
  panel.critDmg = 0
  panel.stunDmgMultiplierBonus = 0
  panel.additionalAbilityActive = 1
  seciliaMechanic.teamPanelEffects!({
    slot: SOURCE_SLOT,
    agent: { id: '1671' },
    cinemaLevel: 0,
    team: [],
    targetSlot,
    targetAgent: { id: '1081' },
    panel,
    sourcePanels: { [SOURCE_SLOT]: { outOfCombat: { ...emptyPanel(), critRate: 0 } } },
    settings: {},
    sourceHitWindows: windows,
  } as unknown as AgentTeamPanelEffectInput)
  return panel
}

describe('1671 sourceHitWindows 直接注入', () => {
  it('unavailable 保留旧满覆盖 approximate；自身额外暴伤也逐位保留', () => {
    const mate = applyWindows(undefined)
    expect(mate.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
    expect(mate.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    expect(applyWindows(undefined, SOURCE_SLOT).critDmg).toBe(SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG)
  })

  it('已知 [] 是确认零 EX：关闭暴伤与失衡易伤，不伪造成满覆盖', () => {
    const panel = applyWindows([])
    expect(panel.critDmg).toBe(0)
    expect(panel.stunDmgMultiplierBonus).toBe(0)
    expect(applyWindows([], SOURCE_SLOT).critDmg).toBe(0)
  })

  it('EX1 cast 的 30s 暴伤边界：边界内及恰好 30s 生效，过后先消失而 40s hit 易伤仍在', () => {
    for (const now of [129.999, 130]) {
      const panel = applyWindows([cast(SECILIA_EX_MOVE_ID, 100, now), hit(SECILIA_EX_MOVE_ID, 100, now)])
      expect(panel.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
      expect(panel.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    }
    const expired = applyWindows([cast(SECILIA_EX_MOVE_ID, 100, 130.001), hit(SECILIA_EX_MOVE_ID, 100, 130.001)])
    expect(expired.critDmg).toBe(0)
    expect(expired.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    expect(SECILIA_EX1_CRIT_WINDOW_SECONDS).toBe(30)
  })

  it('EX1/EX2 cast 无需 hit 即开暴伤；后一次 EX2 cast 刷新前一 EX1 窗口', () => {
    for (const moveId of [SECILIA_EX_MOVE_ID, SECILIA_EX2_MOVE_ID]) {
      const mate = applyWindows([cast(moveId, 100, 130)])
      expect(mate.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
      expect(mate.stunDmgMultiplierBonus).toBe(0)
      expect(applyWindows([cast(moveId, 100, 130)], SOURCE_SLOT).critDmg).toBe(SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG)
    }
    const refreshed = applyWindows([cast(SECILIA_EX_MOVE_ID, 80, 130), cast(SECILIA_EX2_MOVE_ID, 120, 130)])
    expect(refreshed.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
    expect(applyWindows([cast(SECILIA_EX_MOVE_ID, 80, 130.001), cast(SECILIA_EX2_MOVE_ID, 120, 130.001)]).critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
    const expired = applyWindows([cast(SECILIA_EX_MOVE_ID, 80, 150.001), cast(SECILIA_EX2_MOVE_ID, 120, 150.001)])
    expect(expired.critDmg).toBe(0)
  })

  it('单类 unavailable 独立降级：缺 cast 保留暴伤近似，缺 hit 保留易伤近似', () => {
    const noCast = applyWindows([{ kind: 'cast-unavailable', sourceSlot: SOURCE_SLOT }])
    expect(noCast.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
    expect(noCast.stunDmgMultiplierBonus).toBe(0)
    const noHit = applyWindows([{ kind: 'hit-unavailable', sourceSlot: SOURCE_SLOT }])
    expect(noHit.critDmg).toBe(0)
    expect(noHit.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
  })

  it('EX1 的 40s 易伤边界：恰好 40s 生效，过后两类增益都关闭', () => {
    const atBoundary = applyWindows([hit(SECILIA_EX_MOVE_ID, 100, 140)])
    expect(atBoundary.critDmg).toBe(0)
    expect(atBoundary.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    const expired = applyWindows([hit(SECILIA_EX_MOVE_ID, 100, 140.001)])
    expect(expired.critDmg).toBe(0)
    expect(expired.stunDmgMultiplierBonus).toBe(0)
    expect(SECILIA_EX_STUN_WINDOW_SECONDS).toBe(40)
  })

  it('EX2 cast 开 30s 暴伤，EX2 hit 开 40s 易伤；两窗口逐位独立关闭', () => {
    const at30 = applyWindows([cast(SECILIA_EX2_MOVE_ID, 100, 130), hit(SECILIA_EX2_MOVE_ID, 100, 130)])
    expect(at30.critDmg).toBe(SECILIA_TEAM_CRIT_DMG)
    expect(at30.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    for (const now of [130.001, 140]) {
      const panel = applyWindows([cast(SECILIA_EX2_MOVE_ID, 100, now), hit(SECILIA_EX2_MOVE_ID, 100, now)])
      expect(panel.critDmg).toBe(0)
      expect(panel.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
    }
    const expired = applyWindows([cast(SECILIA_EX2_MOVE_ID, 100, 140.001), hit(SECILIA_EX2_MOVE_ID, 100, 140.001)])
    expect(expired.critDmg).toBe(0)
    expect(expired.stunDmgMultiplierBonus).toBe(0)
  })

  it('多来源与 moveId 都参与判定：别槽 EX1、无关招式、未来时点均不能给本槽开窗', () => {
    const foreignAndUnrelated = applyWindows([
      hit(SECILIA_EX_MOVE_ID, 119, 120, 1),
      cast(SECILIA_EX_MOVE_ID, 119, 120, 1),
      hit('1671014', 119, 120),
      cast('1671014', 119, 120),
    ])
    expect(foreignAndUnrelated.critDmg).toBe(0)
    expect(foreignAndUnrelated.stunDmgMultiplierBonus).toBe(0)
    const future = applyWindows([hit(SECILIA_EX_MOVE_ID, 121, 120)])
    expect(future.critDmg).toBe(0)
    expect(future.stunDmgMultiplierBonus).toBe(0)
    const ownEx2 = applyWindows([
      hit(SECILIA_EX_MOVE_ID, 119, 120, 1),
      cast(SECILIA_EX_MOVE_ID, 119, 120, 1),
      hit('1671014', 119, 120),
      hit(SECILIA_EX2_MOVE_ID, 80, 120),
    ])
    expect(ownEx2.critDmg).toBe(0)
    expect(ownEx2.stunDmgMultiplierBonus).toBe(SECILIA_ADDITIONAL_STUN_VULN)
  })
})

describe('panelPhases sourceHitWindows 派发', () => {
  it('把真实 EX hit/cast 按 sourceSlot 填进 1671 钩子；缺记录槽收到已知 []', async () => {
    await setupHarness([{ agentId: '1081' }, { agentId: '1671' }, ''])
    const config = useConfigStore()
    const catalog = useCatalogStore()
    const read = (windows?: readonly SourceHitWindow[]) => {
      const phases = computePanelPhases(1, config, catalog, undefined, undefined, undefined, windows)!
      return {
        critDmg: phases.inCombat.critDmg - phases.outOfCombat.critDmg,
        stun: phases.inCombat.stunDmgMultiplierBonus - phases.outOfCombat.stunDmgMultiplierBonus,
      }
    }
    expect(read()).toEqual({ critDmg: SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG, stun: SECILIA_ADDITIONAL_STUN_VULN })
    expect(read([])).toEqual({ critDmg: 0, stun: 0 })
    expect(read([cast(SECILIA_EX_MOVE_ID, 20, 50, 1)])).toEqual({
      critDmg: SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG,
      stun: 0,
    })
    expect(read([hit(SECILIA_EX_MOVE_ID, 20, 50, 1)])).toEqual({
      critDmg: 0,
      stun: SECILIA_ADDITIONAL_STUN_VULN,
    })
    expect(read([cast(SECILIA_EX_MOVE_ID, 20, 50, 1), hit(SECILIA_EX_MOVE_ID, 20, 50, 1)])).toEqual({
      critDmg: SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG,
      stun: SECILIA_ADDITIONAL_STUN_VULN,
    })
    expect(read([cast(SECILIA_EX_MOVE_ID, 20, 50.001, 1)])).toEqual({ critDmg: 0, stun: 0 })
    expect(read([hit(SECILIA_EX_MOVE_ID, 20, 50.001, 1)])).toEqual({
      critDmg: 0,
      stun: SECILIA_ADDITIONAL_STUN_VULN,
    })
    expect(read([cast(SECILIA_EX2_MOVE_ID, 20, 50, 1)])).toEqual({
      critDmg: SECILIA_TEAM_CRIT_DMG + SECILIA_SELF_CRIT_DMG,
      stun: 0,
    })
    expect(read([hit(SECILIA_EX2_MOVE_ID, 20, 60, 1)])).toEqual({
      critDmg: 0,
      stun: SECILIA_ADDITIONAL_STUN_VULN,
    })
    expect(read([cast(SECILIA_EX_MOVE_ID, 49, 50, 0), hit(SECILIA_EX_MOVE_ID, 49, 50, 0)])).toEqual({ critDmg: 0, stun: 0 })
  }, 120000)
})

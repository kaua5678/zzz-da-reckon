import { describe, expect, it, vi } from 'vitest'
import { setupHarness } from '@/test/harness'
import { useResourceCalc } from '@/composables/useResourceCalc'
import * as teamSolver from '@/composables/resourceCalc/solveTeam'
import { createOuterLoopSolver } from '@/composables/resourceCalc/outerLoop'
import type { CalcRoundResult } from '@/composables/resourceCalc/roundResult'
import { continuityTruncEnabled, deliveredStunWindowClip } from '@/composables/resourceCalc/stunWindowDelivery'
import { BALANCED_FAST_APPROXIMATION_SETTING } from '@/data/resourceDefaults'

// One clip pass from solveTeam. Each call starts with fresh feedback threads unless
// balanced-fast mode is active and the caller supplies a previous round.
function createClipFeedbackMap(input: teamSolver.SolveTeamInput) {
  const solve = createOuterLoopSolver({ ...input, defaultStunLastWindowClip: () => undefined })
  return (clip: number, previous?: CalcRoundResult) => {
    const { out, outerExit } = solve(false, undefined, undefined, undefined, undefined, clip, previous)
    return {
      out, outerExit,
      clip: deliveredStunWindowClip(out.resourceResult, input.stunWindowDur, continuityTruncEnabled()),
    }
  }
}

async function fixture(fast: boolean) {
  const { config } = await setupHarness([
    { agentId: '1601' }, { agentId: '1361' }, { agentId: '1661' },
  ], { fixtures: 'product', recommendedBuild: true })
  config.setActionCount(1, 'parryCount', 7)
  config.enemy.stunCountLock = 4
  config.setMechanicSetting(BALANCED_FAST_APPROXIMATION_SETTING, Number(fast))

  // Observe the real solve input, including its configured runCalcRound closure.
  const spy = vi.spyOn(teamSolver, 'solveTeam')
  try {
    expect(useResourceCalc().resourceResult.value).toBeTruthy()
    expect(spy).toHaveBeenCalledTimes(1)
    const [input] = spy.mock.calls[0]!
    expect(input.resourceConfig.balancedFastApproximation).toBe(fast)
    return createClipFeedbackMap(input)
  } finally {
    spy.mockRestore()
  }
}

// A reproducer of the open issue. Opt in to inspect it when the solver changes:
// PROBE_CLIP_FEEDBACK=1 npm run test:scope -- src/composables/__tests__/clipFeedbackCycle.test.ts
describe.runIf(process.env.PROBE_CLIP_FEEDBACK === '1')('same-K clip feedback on the training dummy', () => {
  it.each([false, true])('reproduces a period-two orbit (balanced-fast=%s)', async fast => {
    const project = await fixture(fast)
    const first = project(0)
    const low = project(first.clip)
    const high = project(low.clip)
    expect(low.clip).toBeCloseTo(6.253936502, 6)
    expect(high.clip).toBeCloseTo(7.365770088, 6)
    expect(project(high.clip).clip).toBe(low.clip)
    expect(project(low.clip).clip).toBe(high.clip)
    const midpoint = (low.clip + high.clip) / 2
    expect(project(midpoint).clip).toBe(high.clip)

    // Half-step damping has its own two-cycle on the same two action branches.
    const dampedLow = (2 * low.clip + high.clip) / 3
    const dampedHigh = (low.clip + 2 * high.clip) / 3
    expect(project(dampedLow).clip).toBe(high.clip)
    expect(project(dampedHigh).clip).toBe(low.clip)
    expect((dampedLow + high.clip) / 2).toBeCloseTo(dampedHigh, 12)
    expect((dampedHigh + low.clip) / 2).toBeCloseTo(dampedLow, 12)

    for (const step of [low, high]) {
      expect(step.outerExit).toBe('stable')
      expect(step.out.resourceResult.plannedStunCount).toBe(4)
      expect(step.out.stunPool.stunCount).toBe(4)
      expect(step.out.resourceResult.overflowSeconds).toBe(0)
      const cold = project(step.clip).clip
      for (const seed of [low.out, high.out]) {
        expect(project(step.clip, seed).clip).toBe(cold)
      }
    }

    // The residual changes sign at a jump in the pool's in-window share.
    // Narrowing a sign bracket here can leave a finite fixed-point residual.
    const left = project(6.91799996)
    const right = project(6.91800001)
    expect(left.clip).toBe(high.clip)
    expect(right.clip).toBe(low.clip)
    const fraction = (round: CalcRoundResult) => round.stunPool.contributions
      .find(row => row.slot === 0 && row.moveId === '1601106')?.inAxisFraction
    expect(fraction(left.out)).toBeCloseTo(9 / 14, 12)
    expect(fraction(right.out)).toBeCloseTo(8 / 14, 12)
  })
})

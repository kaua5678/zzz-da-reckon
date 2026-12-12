/**
 * 难度曲线 worker 入口（**全仓第一个 Web Worker**，2026-10-09；2026-10-16 T181 池化）。
 *
 * 职责：在独立线程里跑 `computeDifficultyCurves`，把主线程从「单队 3~4s 不可切分同步段」里解放出来。
 * 主线程侧的协议、池化调度、取舍依据与实测读数见 `./difficultyCurveRunner.ts` 文件头（**先读它**）。
 *
 * ## 协议（池化后：init 一次 + 逐队领活）
 *
 * `{type:'init', request}` → 建场景 + 自 fetch 静态数据 → 回 `ready`；
 * 之后每条 `{type:'preset', index}` 算 `request.presets[index]` 这一个预设，逐行回 `row`
 * （带 `presetIndex`，主线程按它归位），算完回 `presetDone` 等下一个队。
 *
 * 为什么「init 一次 + 索引寻址」而不是每队一条完整请求：队伍数据（preset / boss / phase / 环境道表）
 * 在整批里是同一份，重复传只会让每条消息多几 KB 的克隆；而 `configState` 与 `fusionRules`
 * 在整批里也恒定（曲线只改**场景内**的副本）。
 *
 */
import type { CurveWorkerMessage, CurveWorkerRequest } from './difficultyCurveRunner'

const ctx = self as unknown as {
  postMessage(message: CurveWorkerMessage): void
  onmessage: ((e: MessageEvent<CurveWorkerRequest>) => void) | null
}

let runPreset: ((index: number) => void) | null = null

// 入口同步接收第一条 init。角色模块可反向引用引擎分块，须等入口完成求值后再装配。
ctx.onmessage = async ({ data: msg }) => {
  try {
    if (msg.type === 'init') {
      const [{ ensureAllAgentMechanics }, { createCurveWorkerSession }] = await Promise.all([
        import('@/mechanics/ensure'),
        import('./difficultyCurveSession'),
      ])
      await ensureAllAgentMechanics()
      runPreset = await createCurveWorkerSession(msg.request, message => ctx.postMessage(message))
      ctx.postMessage({ type: 'ready' })
      return
    }
    if (!runPreset) throw new Error('worker 未 init 就收到 preset 消息')
    runPreset(msg.index)
  } catch (err) {
    ctx.postMessage({ type: 'error', error: String((err as Error)?.stack ?? err) })
  }
}

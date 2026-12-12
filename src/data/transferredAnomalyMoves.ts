export const YUZUHA_FIREWORK_MOVE_ID = '1411020'
export const YUZUHA_FIREWORK_EXTREME_MOVE_ID = '1411021'

/** These moves transfer another agent's buildup and cannot take priority as main applier. */
export const TRANSFERRED_BUILD_UP_MOVE_IDS: ReadonlySet<string> = new Set([
  YUZUHA_FIREWORK_MOVE_ID,
  YUZUHA_FIREWORK_EXTREME_MOVE_ID,
])

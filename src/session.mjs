/**
 * [INPUT]: 依赖计划动作、用户审批与主进程焦点采样。
 * [OUTPUT]: 校验任务授权并将已批准的动作交给宿主。
 * [POS]: 复核桌面焦点交接。区分面板起点和未知焦点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  action,
  axTarget,
  canShareTaskApproval,
  createAxContext,
  delay,
  describe,
  isAxClick,
  isModelOutputError,
  lowRiskClick,
  observedLabel,
  modelText,
  ocrTarget,
  resolveAxBinding,
  toPoint,
  visibleOnly,
} from './actions.mjs'
import { axPromptObservation, diffAxPromptObservations } from './ax-state.mjs'
import { actionMadeProgress, sliceDesktopBatch } from './loop-policy.mjs'
import {
  createActionEvidence, createTurnHistory, sameShareScope, visibleTextContext, visibleTextLines,
} from './turn-history.mjs'
import {
  assessSafetyFloor,
  evaluateApproval,
  hasMultilineText,
  isEditableLabel,
  isEditableRole,
  isSendAction,
  isSensitiveDraftText,
  isSensitiveLabel,
  isSensitiveRole,
  isValidAskPolicy,
  matchesVoiceSendRequest,
  needsDraftReview,
} from './safety-floor.mjs'
import { containsSecretOrSensitive, isSameFocusOwner, suggestWorkflow } from './workflows.mjs'
import { PlanningTurn, StalePlan, untilAbort } from './planning-turn.mjs'
import { changeIntent, explain, localReply, progressOf, questionKind, requestClauses } from './paused-questions.mjs'
import { Activity, TaskBudget, isPlainReceiptText } from './activity.mjs'
import { createTaskProgress, oscillatingScroll, planStableBatch } from './task-progress.mjs'
import { browserAddress, quickPlan, withdrawnAddress } from './fast.mjs'
import { formatFollowUpRevision, validateFollowUpDecision } from './follow-up.mjs'
import { compactHistoryMilestones, normalizeRevisions } from './context-compaction.mjs'
import { planLocal, withdrawnCommand as withdrawn } from './local.mjs'

export const COUNTDOWN_MS = 2500
export const REVISION_WAIT_MS = 10_000
export const MAX_CARRIED_HISTORY = 24
export const ROUNDS_PER_CHECKPOINT = 20
export const MAX_ROUNDS = 60
export const STEPS_PER_CHECKPOINT = 60
export const MAX_STEPS = 180

const actionFocus = Symbol('actionFocus')

export function canCountdown(a, config) {
  if (isValidAskPolicy(config.askPolicy)) return false
  if (assessSafetyFloor(a, { observedLabel: a?.[observedLabel], ocrTarget: a?.[ocrTarget] }).blocked) return false
  return (
    config.desktop === true &&
    config.countdown !== false &&
    !config.continuous &&
    config.brain !== 'dual' &&
    a.name === 'click' &&
    !a[ocrTarget] &&
    !isAxClick(a) &&
    !a.messageReview &&
    !a.review
  )
}

export const defaults = Object.freeze({
  desktop: false,
  mode: 'local',
  brain: 'single',
  continuous: false,
  prelocate: false,
  speed: 'normal',
  guide: false,
  dryRun: false,
  askPolicy: null,
  fastClicks: false,
  taskReview: false,
  autoOrdinary: false,
  turbo: false,
  countdown: false,
  verifyGoal: false,
  reviseGoal: false,
  fastDecision: false,
  incremental: false,
  quick: true,
  localOcr: false,
  localAx: false,
  pointAndSpeak: true,
  axTree: false,
  displayId: null,
  region: null,
})

export async function openPractice(session, configure, trial) {
  if (session.task) return { ok: false }
  const { desktop, mode, guide, dryRun } = session.config
  if (desktop || mode !== 'local' || guide || dryRun) await configure({ ...defaults })
  if (session.config.desktop || session.config.mode !== 'local' || session.task) return { ok: false }
  if (!trial) return { ok: true }
  await session.submit('mark 500,500')
  return { ok: session.state.phase === 'done' }
}

const clicks = new Set(['click', 'doubleClick', 'rightClick'])
const repeatableNavKeys = new Set(['up', 'down', 'left', 'right', 'pageup', 'pagedown', 'tab', 'shift+tab'])
const focusShiftKeys = new Set([
  'tab',
  'shift+tab',
  'escape',
  'enter',
  'shift+enter',
  'space',
  'primary+f',
  'primary+k',
  'primary+l',
  'primary+t',
  'primary+shift+t',
  'primary+n',
  'primary+tab',
  'primary+shift+tab',
])
const isInput = (a) => !visibleOnly.has(a.name) && a.name !== 'move'

function canRecoverValidation(task, config) {
  return Boolean(
    config.desktop && !config.guide && !config.localOcr && !task.flow && (task.evidence != null || task.frame != null),
  )
}

function canRepeatNavigation(task, a, config) {
  if (!config.desktop || config.guide || task.flow) return false
  if (a.name !== 'scroll' && !(a.name === 'key' && repeatableNavKeys.has(a.key))) return false
  if (task.before == null || task.frame == null || task.frame === task.before) return false
  const recent = task.history.slice(-6)
  return recent.length < 6 || !recent.every((old) => describe(old) === describe(a))
}

function sameSpot(a, b) {
  return Math.abs(a.x - b.x) <= 8 && Math.abs(a.y - b.y) <= 8
}

function recentClicks(history) {
  return history.filter((b) => clicks.has(b.name)).slice(-4)
}

function justTypedDraft(history, includeEdits = false) {
  let draft = ''
  for (let i = history.length - 1; i >= 0; i--) {
    const act = history[i]
    if (!isInput(act)) continue
    if (act.name === 'type') draft = act.text + draft
    else if (act.name === 'key' && act.key === 'shift+enter') draft = '\n' + draft
    else if (includeEdits && act.name === 'key' && act.key === 'primary+a') {
      if (draft) break
    } else if (includeEdits && (act.name === 'scroll' || (act.name === 'key' && act.key !== 'enter'))) continue
    else break
  }
  return draft
}

function canRepeatClick(task, a, config) {
  if (
    !config.desktop ||
    config.guide ||
    task.flow ||
    a.name !== 'click' ||
    !(a.review || a.messageReview) ||
    a[ocrTarget] ||
    isAxClick(a)
  )
    return false
  if (task.before == null || task.frame == null || task.frame === task.before) return false
  const recent = recentClicks(task.history)
  const same = recent.filter((b) => sameSpot(a, b))
  const previous = same.at(-1)
  if (previous?.name !== 'click' || previous[ocrTarget] || isAxClick(previous)) return false

  if (a.messageReview || previous.messageReview) {
    if (!a.messageReview || !previous.messageReview) return false
    return justTypedDraft(task.history, true) === a.messageReview.text
  }

  return previous === recent.at(-1) && same.length < 3
}

function repeatedClickFeedback(task, a, config) {
  if (a.messageReview || recentClicks(task.history).findLast((b) => sameSpot(a, b))?.messageReview)
    return 'This Send click repeats a recent action. Check whether the message was already sent. Do not resend it. For another requested reply, type the new draft and verify the recipient and complete text first.'
  const hint =
    'This click repeats a recent click at the same spot. If the text field is focused, use primary+a (if replacing) and type directly without clicking again.'
  if (!a.review && canRepeatClick(task, { ...a, review: 'repeat' }, config))
    return hint + ' To repeat a pagination or stepper click on this updated screen, include a short "review" reason explaining why.'
  return hint + ' Otherwise choose a different control or use keyboard navigation.'
}

export function goalCorrection(text) {
  const marked =
    /^(?:改口\s*[:：,，。…]*\s*|(?:revise|modificar)\s*[:：]\s*|revise the current task\b\s*[:：,]?\s*)([\s\S]*)$/i.exec(text)
  if (marked) return marked[1].trim()
  const cueEn =
    /^(?:(?:wait|hold on)\s*[,，.…!！]*\s*)?(?:no\s*[,，.…]+\s*actually|actually|instead|change\s+(?:that|it)\s+to|switch\s+(?:(?:that|it)\s+)?to|make\s+(?:that|it))\b[\s,，:：.…—-]*([\s\S]*)$/i.exec(
      text,
    )
  if (cueEn) return cueEn[1].trim()
  if (
    /^(?:no\s*[,，.…]*\s*)?(?:use|choose|select|pick|click|leave|keep)\b[\s\S]*\binstead\b[\s\S]*$/i.test(text) ||
    /^no\s*[,，.…]+\s*(?:use|choose|select|pick|click|change|switch|leave|keep)\b[\s\S]*$/i.test(text)
  )
    return text
  const cueZh =
    /^(?:(?:等等|等一下|慢着)\s*[,，.…!！]*\s*)?(?:不对|不是|其实|换一下|改一下)(?:[,，:：.…—\s]+([\s\S]*)|$)/.exec(
      text,
    )
  if (cueZh) return (cueZh[1] ?? '').trim()
  if (
    /^(?:只改|只把|改[到成为])/.test(text) &&
    /[,，。；;]\s*[^,，。；;“”「」"\n]*(?:照旧|不变|别动|不要动)(?=[,，。；;.!！\s]|$)/.test(
      text.replace(/"[^"]*"|“[^”]*”|「[^」]*」/g, '""'),
    )
  )
    return text
}

function canReviseTask(task) {
  return task && !task.local && !task.external && !task.workflow
}

function keepsInterruptedText(revision) {
  const [first, ...rest] = requestClauses(revision)
  return (
    /^(?:请?(?:保留|补全|补完)原文|(?:keep|finish) the original text|(?:conserva|mantén|completa) el texto original)$/i.test(first) &&
    rest.every((part) => /^(?:(?:补充|添加)备注|(?:不要|别)发送|add a note|do not send|don't send|añade una nota|no enviar)$/i.test(part))
  )
}

export const newTask = /^(?:new task|新任务)\s*[:：]\s*(.+)$/i

function followUpKind(text) {
  const payload = goalCorrection(text) ?? newTask.exec(text)?.[1] ?? text
  if (!payload) return
  const question = questionKind(payload)
  if (question && question !== 'clarify') return question
  if (payload !== text && /^no$/i.test(payload)) return 'clarify'
  const intent = changeIntent(payload)
  if (!intent) return 'pause'
  if (/^do not send\b/i.test(payload) && !/[?？]/.test(payload) && /^(?:save|keep|leave)\b/i.test(intent))
    return questionKind(intent)
  return question
}

function modelGoal(goal, revisions) {
  return revisions ? { originalRequest: goal, revisions } : goal
}

function pairedBatchType(pending) {
  if (!Array.isArray(pending) || pending.length < 2) return null
  if (pending[1]?.name === 'type') return pending[1]
  if (pending[1]?.name === 'key' && pending[1].key === 'primary+a' && pending[2]?.name === 'type') {
    return pending[2]
  }
  return null
}

function differentFocus(previous, currentFocus) {
  return currentFocus != null && previous?.[actionFocus] != null && previous[actionFocus] !== currentFocus
}

function repeatedInput(history, a, currentFocus = null, pending = null, frameChanged = false) {
  if (a.name === 'type') {
    const last = history.findLast((b) => isInput(b) && b.key !== 'primary+a')
    return last?.name === 'type' && last.text === a.text
  }
  if (!clicks.has(a.name)) return false
  const recent = recentClicks(history)
  const match = recent.findLast((b) => {
    if (differentFocus(b, currentFocus)) return false
    if (a[ocrTarget] && b[ocrTarget] && a[ocrTarget].toLowerCase() !== b[ocrTarget].toLowerCase()) return false
    return sameSpot(a, b)
  })
  if (!match) return false
  const nextType = a.name === 'click' && !a.messageReview && frameChanged ? pairedBatchType(pending) : null
  if (nextType) {
    const matchIndex = history.lastIndexOf(match)
    if (matchIndex >= 0) {
      const between = history.slice(matchIndex + 1)
      const submittedOrSwitched = between.some(
        (b) =>
          Boolean(b.messageReview) ||
          (b.name === 'key' && b.key === 'enter') ||
          (clicks.has(b.name) && !sameSpot(a, b)),
      )
      if (submittedOrSwitched) {
        const lastTyped = history.findLast((b) => b.name === 'type')
        const sentSinceLastType =
          lastTyped != null &&
          history.slice(history.lastIndexOf(lastTyped) + 1).some(
            (b) => Boolean(b.messageReview) || (b.name === 'key' && b.key === 'enter'),
          )
        if (!lastTyped || lastTyped.text !== nextType.text || sentSinceLastType) {
          return false
        }
      }
    }
  }
  return true
}

function asksForLabel(goal) {
  const q = goal.trim().replace(/[?？]$/, '').trim()
  return (
    /^what does (?:the |this |that )?(?:button|label|message|title|banner|dialog|text) (?:say|read|show)$/i.test(q) ||
    /^what(?: is|['’]s) (?:the )?(?:button (?:text|label)|text on (?:the |this |that )?button)$/i.test(q) ||
    /^(?:这[个条]?|那[个条]?|当前的?)?(?:按钮|标签|提示|标题|消息|弹窗)(?:上面?|里|中|的文字|的文本)?(?:写[着了]?|显示[着的]?|是)(?:的)?什么$/.test(q) ||
    /^(?:¿?qué dice el botón|o que diz o botão)$/i.test(q)
  )
}

function claimedAction(goal, answer) {
  const request = goal.trim().replace(/^(?:please |请帮我|请|帮我|麻烦你|por favor[ ,]+)\s*/i, '')
  const result = answer.trim().replace(/^(?:i(?:'ve| have)? |我)/i, '')
  const command =
    /^(?:click|press|type|drag|select|open|delete|save|enter|change|choose|toggle|turn on|turn off|haz clic|pulsa|guarda|abre|cambia|selecciona|clique|pressione|salve|abra|altere|selecione)\b/i.test(
      request,
    ) || /^(?:点击|点一下|双击|选择|选中|选(?=[一二两三四五六七八九十0-9])|输入|按下|打开|关闭|拖动|改成|换成|保存|把|将)/.test(request)
  const politeRequest =
    /^(?:can|could|would) you (?:please )?(?:click|press|type|drag|select|open|delete|save|enter|change|choose|toggle|turn on|turn off)\b/i.test(
      request,
    )
  if (!command && !politeRequest) return false
  if (!politeRequest && /[?？]$/.test(request)) return false
  return (
    (isPlainReceiptText(result) && !/^ok[.!]?$/i.test(result)) ||
    /^(?:completed|success(?:ful(?:ly)?)?|clicked|pressed|typed|entered|dragged|selected|opened|saved|changed|turned|toggled|guardado|salvo|alterado|modificado)\b/i.test(
      result,
    ) ||
    /^(?:已(?:经)?(?:点击|按下|输入|选|打开|关闭|保存|修改|更改|切换|拖动)|完成了|选好了)/.test(result) ||
    /^(?:done\b|已(?:经)?完成)/i.test(result)
  )
}

const repeatKey = (a) => (a.name === 'draw' ? JSON.stringify(a.points) : describe(a))

const DUP_DRAG_WINDOW = 24
export function repeatedDrag(history, a, currentFocus) {
  if (!Array.isArray(history) || a?.name !== 'drag') return -1
  if (![a.x, a.y, a.x2, a.y2].every(Number.isFinite)) return -1
  const started = Math.max(0, history.length - DUP_DRAG_WINDOW)
  for (let i = history.length - 1; i >= started; i--) {
    const b = history[i]
    if (differentFocus(b, currentFocus)) continue
    if (b?.name === 'key' && /^(primary\+z|ctrl\+z|primary\+y|delete|backspace)$/i.test(String(b.key || '')))
      return -1
    if (b?.name === 'drag' && b.x === a.x && b.y === a.y && b.x2 === a.x2 && b.y2 === a.y2) return i
  }
  return -1
}

function checkModelStep(task, a, config) {
  if (a.name === 'done') {
    const acted = task.history.some(isInput)
    if (task.turn && task.verifiedTurn === task.turn) return
    if (acted && !task.recoveredVerified && (task.before == null || task.frame == null || task.before === task.frame))
      throw Error('未观察到界面变化，无法确认操作结果，请检查屏幕')
    if (
      config.desktop &&
      !config.guide &&
      !acted &&
      !config.dryRun &&
      (claimedAction(task.goal, a.text) || task.revisions?.some((goal) => claimedAction(goal, a.text)))
    )
      throw Error('尚未执行操作，无法确认结果，请检查屏幕')
    return
  }
  const last = task.history.slice(-2)
  const scrollLoop = !(config.desktop && task.progress && task.frame != null) && oscillatingScroll(task.history, a)
  const repeatedNonClick =
    scrollLoop ||
    (!clicks.has(a.name) &&
      last.length === 2 &&
      last.every((old) => repeatKey(old) === repeatKey(a)) &&
      !canRepeatNavigation(task, a, config))
  const frameChanged = task.before != null && task.frame != null && task.frame !== task.before
  const repeatedClickOrType =
    repeatedInput(task.history, a, task.focus, task.pending, frameChanged) && !canRepeatClick(task, a, config)
  const canRetry = canRecoverValidation(task, config) && !a[ocrTarget] && !isAxClick(a)
  const dragRepeat = a.name === 'drag' && !a.review && canRetry ? repeatedDrag(task.history, a, task.focus) : -1
  if (repeatedNonClick || repeatedClickOrType || dragRepeat >= 0) {
    const fallbackError = Error('检测到连续重复的动作，请接管或换个说法')
    if (canRetry) {
      const reason =
        dragRepeat >= 0
          ? 'This drag (' +
            describe(a) +
            ') is exactly the same as the drag in your recent history. Check the latest screenshot. If the requested effect is already visible, continue to the next step. If another drag is necessary, explain why in a "review" field.'
          : clicks.has(a.name)
            ? repeatedClickFeedback(task, a, config)
            : a.name === 'type'
              ? 'This text was already typed in the previous step. Check the current screen and move to the next unsatisfied step, or return done if finished.'
              : scrollLoop
                ? 'You have been scrolling back and forth without acting. Check earlierActionsSummary and completedActions notes for completed items, then act directly on the next visible unprocessed item or return done.'
                : 'This action repeats previous steps. Re-read the current screen and choose a different action or control.'
      throw new StalePlan('validation', {
        data: { rejectedAction: describe(a), reason },
        fallbackError,
      })
    }
    throw fallbackError
  }
}

function focusChanged(host, expected) {
  return expected !== undefined && host.focusToken?.() !== expected
}

function focusName(host, focus) {
  try {
    const name = host.focusName?.(focus)
    if (typeof name !== 'string') return
    const label = name.trim()
    if (label && label !== String(focus).trim()) return label
  } catch {}
}

function modelBatch(batch, adaptive, before, frame, allowUnchanged = false) {
  const next = sliceDesktopBatch(batch, { adaptive, isInput, isAxClick })
  if (adaptive && before != null && (frame == null || (frame === before && !allowUnchanged)) && next.some(isInput))
    throw Error('未观察到界面变化，无法确认操作结果，请检查屏幕')
  return next
}

function batchSignature(task, config) {
  const signature = JSON.stringify(task.pending.map((a) => [repeatKey(a), a[ocrTarget]]))
  const allowSingle =
    task.pending.length === 1 &&
    (canRepeatClick(task, task.pending[0], config) || canRepeatNavigation(task, task.pending[0], config))
  if (
    !allowSingle &&
    task.previousBatch === signature &&
    (task.repeatedBatch || task.pending.some((a) => a.name === 'type'))
  ) {
    const fallbackError = Error('检测到连续重复的动作，请接管或换个说法')
    if (canRecoverValidation(task, config) && !task.pending.some((a) => a[ocrTarget] || isAxClick(a))) {
      throw new StalePlan('validation', {
        data: {
          rejectedAction: task.pending.map(describe).join(' → '),
          reason:
            'This batch repeats the previous step. Inspect the current screen and propose a different next action, or return done if the task is already satisfied.',
        },
        fallbackError,
      })
    }
    throw fallbackError
  }
  return signature
}

function scrubAxText(text, task) {
  if (typeof text !== 'string' || !text || !task?.axLabels?.size) return text
  const goalText = typeof task.goal === 'string' ? task.goal : JSON.stringify(task.goal ?? '')
  let out = text
  for (const label of [...task.axLabels].sort((a, b) => b.length - a.length)) {
    if (label.length >= 2 && !goalText.includes(label) && out.includes(label)) {
      out = out.replaceAll(label, '[control]')
    }
  }
  return out
}

function scrubAxAction(a, task) {
  if (!task?.axLabels?.size) return a
  if (a.review) {
    const scrubbed = scrubAxText(a.review, task).trim()
    a.review = scrubbed || '需要确认此操作'
  }
  if (a.expectedEffect) a.expectedEffect = scrubAxText(a.expectedEffect, task)
  if (a.label) a.label = scrubAxText(a.label, task)
  return a
}

function sharedHistory(task) {
  if (!task.axLabels?.size) return task.history
  return task.history.map((a) => (a.name === 'type' ? { ...a, text: scrubAxText(a.text, task) } : a))
}

function historyStepOffset(task) {
  return Math.max(0, (task.spentSteps ?? 0) - task.history.length)
}

const staleMessages = {
  capture_timeout: '屏幕画面读取超时，请重试',
  capture: '无法读取屏幕画面，请重试',
  display: '显示器状态持续变化，请稍后重试',
  target: '目标位置持续变化，请等界面稳定后重试',
  body: '界面持续变化，请等画面稳定后重试',
}

async function modelPlan(host, task, config, memory, signal, { focus, inputHeld, clearApproval }) {
  const { goal, revisions, history, rounds, activity, voice, before } = task
  let frame
  task.reviewer = null
  let adaptive = false
  let unchangedTurn = false
  if (focus === undefined && config.desktop && !config.guide) focus = host.focusToken?.()
  task.planningFocus = focus
  if (revisions && !task.revisionTargetVerified) {
    if (focus === null || focus !== task.revisionTarget)
      throw Error('请在原窗口修改进行中的任务，或输入完整要求')
    task.revisionTargetVerified = true
  } else if (rounds === 1 && config.reviseGoal) {
    task.revisionTarget = focus
  }
  const turn = task.turn
  const shareScope = config.desktop ? host.shareScope?.() : undefined
  if (!sameShareScope(task.shareScope, shareScope)) {
    task.actionEvidence = null
    task.sharedFrame = null
    task.turnHistory = null
    task.lastAxPrompt = null
    task.lastAxObservation = null
    task.axReadback = null
    task.axDelta = null
    task.waitWakeup = null
    task.lastVisibleText = null
    task.shareScope = shareScope
  }
  task.evidence = undefined
  const inScope = () => !config.desktop || sameShareScope(shareScope, host.shareScope?.())
  const currentWindow = () => task.axContext?.windowId ?? focus
  function discardObservation() {
    task.visibleTextObservation = null
    task.verifiedTurn = null
    task.axContext?.invalidate()
    task.axContext = null
  }
  discardObservation()
  const planTask = {
    watchFrame(frameData, compact) {
      signal.throwIfAborted()
      if (config.desktop && host.watchPlanning) {
        turn.watch((options) =>
          host.watchPlanning({
            ...options,
            frame: frameData,
            compact,
            initialFocus: focus,
            baseline: task.evidence,
            strict: () => Boolean(turn.strictWatch),
            tolerateDynamicBody: () => Boolean(task.dynamicBody && !turn.strictWatch),
            tolerateDynamicTarget: () => Boolean(task.dynamicTarget && !turn.strictWatch),
          }),
        )
      }
    },
    isStreamPrefix: (actions) => turn.isPrefix(actions),
    streamActions(run, requestSignal, guarded) {
      const owner = config.desktop && host.previewAnnotation ? host.focusToken?.() : null
      const preview =
        owner == null
          ? null
          : {
              draw(a) {
                if (!inputHeld() && !task.flow?.hold && !focusChanged(host, owner)) host.previewAnnotation(a)
              },
              clear: () => host.clearPreview?.(),
            }
      return turn.stream(run, requestSignal, guarded, preview)
    },
    goal: modelGoal(goal, revisions),
    history: sharedHistory(task),
    historyStepOffset: historyStepOffset(task),
    rounds,
    activity,
    voice,
    flow: task.flow,
    ...(task.unresolvedInput && { unresolvedInput: task.unresolvedInput }),
    inputAt: task.inputAt,
    priorEvidence: task.priorEvidence,
    lastInputAction: task.lastInputAction,
    ...(task.validationFeedback && { validationFeedback: task.validationFeedback }),
    recordEvidence(value) {
      signal.throwIfAborted()
      if (task.evidence != null && task.evidence !== value) discardObservation()
      task.evidence = value
    },
    recordObservation(observation) {
      signal.throwIfAborted()
      discardObservation()
      const ctx = createAxContext(observation)
      task.axContext = ctx
      task.lastAxObservation = observation
      if (observation.visibleText && !ctx.sensitiveFocused) {
        task.visibleTextObservation = { scope: observation.windowId, lines: visibleTextLines(observation.visibleText) }
      }
      const promptObservation = axPromptObservation(ctx, { allowReadOnly: config.guide === true })
      task.axDelta = task.turnHistory?.hasAxBase() ? diffAxPromptObservations(task.lastAxPrompt, promptObservation) : null
      if (promptObservation) task.axPromptActive = true
      if (!task.axLabels) task.axLabels = new Set()
      for (const label of ctx.exposedLabels()) task.axLabels.add(label)
      if (turn) turn.axContext = ctx
      return ctx
    },
    recordAxReadback(readback) {
      signal.throwIfAborted()
      task.axReadback = readback ?? null
    },
    recordSharedFrame(image) {
      signal.throwIfAborted()
      if (!config.desktop || config.guide || config.dryRun || !image || !inScope()) return
      task.sharedFrame = { frame: rounds, image, scope: shareScope, window: currentWindow() }
      task.actionEvidence?.observed(task.sharedFrame, {
        progressed: actionMadeProgress({
          readback: task.axReadback,
          visualChanged: task.priorEvidence && task.evidence && host.hasVisibleProgress
            ? host.hasVisibleProgress(task.priorEvidence, task.evidence, task.lastInputAction)
            : false,
        }),
      })
    },
    get actionViews() {
      if (!inScope() || task.axContext?.sensitiveFocused ||
          task.axContext?.sensitiveBoundaryUnknown) return []
      return task.actionEvidence?.planningViews({ scope: shareScope, window: currentWindow() }) ?? []
    },
    get visibleTextObservation() {
      return inScope() ? task.visibleTextObservation : null
    },
    get screenText() {
      return visibleTextContext(planTask.visibleTextObservation, task.turnHistory?.hasTurns() ? task.lastVisibleText : null)
    },
    recordDialogueTurn(entry) {
      signal.throwIfAborted()
      if (!inScope()) return
      planTask.recordSharedFrame(entry?.image)
      if (!task.turnHistory) task.turnHistory = createTurnHistory()
      const { uiControls, uiControlsDelta } = JSON.parse(entry.userText)
      task.lastVisibleText = task.visibleTextObservation
      task.lastAxPrompt = uiControls || uiControlsDelta
        ? axPromptObservation(task.axContext, { allowReadOnly: config.guide === true })
        : null
      task.turnHistory.record(
        entry && typeof entry.assistantText === 'string'
          ? { ...entry, assistantText: scrubAxText(entry.assistantText, task) }
          : entry,
      )
    },
    get dialogueTurns() {
      return inScope() ? task.turnHistory?.turns() : undefined
    },
    get waitWakeup() {
      return task.waitWakeup ?? null
    },
    get axContext() {
      return task.axContext
    },
    get lastAxObservation() {
      return task.lastAxObservation ?? null
    },
    get axReadback() {
      return task.axReadback ?? null
    },
    get axDelta() {
      return task.axDelta ?? null
    },
    get axPromptActive() {
      return task.axPromptActive === true
    },
    useGoal(text) {
      signal.throwIfAborted()
      if (task.flow && text) task.goal = text
    },
    setReviewer(check) {
      signal.throwIfAborted()
      task.reviewer = check
    },
    config,
    memory: memory.slice(),
    ...(task.compactedMilestones?.length ? { compactedMilestones: task.compactedMilestones.slice() } : {}),
    unchanged: (hash) => before != null && hash === before,
    onGoalVerified: () => {
      signal.throwIfAborted()
      if (task.turn === turn) task.verifiedTurn = turn
    },
    canVerifyGoal: () => before != null && frame != null && frame !== before,
    assertNextStep: (next) =>
      checkModelStep({ goal, revisions, history, before, frame, voice, flow: task.flow, focus }, next, config),
    observe: ({ hash }) => {
      signal.throwIfAborted()
      if ((frame != null || task.verifiedTurn) && frame !== hash) discardObservation()
      frame = hash
    },
    async observeAfterInput(capture, digest, sufficient) {
      adaptive = true
      const pauses = before != null && isInput(history.at(-1)) ? [0, 50, 150] : [0]
      let sample
      for (const pause of pauses) {
        if (pause) await delay(pause, signal)
        signal.throwIfAborted()
        if (focus !== undefined && pause) {
          const current = host.focusToken?.()
          if (current !== focus) clearApproval()
          focus = current
        }
        discardObservation()
        sample = await capture()
        signal.throwIfAborted()
        if (focusChanged(host, focus)) {
          clearApproval()
          if (pause !== pauses.at(-1)) continue
          throw Error('无法确认目标窗口，已取消输入')
        }
        frame = digest(sample)
        if (frame !== before && (!sufficient || sufficient(sample))) break
      }
      if (
        before != null &&
        frame != null &&
        frame === before &&
        (task.unchangedConsecutive ?? 0) === 0 &&
        canRecoverValidation({ ...task, frame }, config)
      ) {
        unchangedTurn = true
        if (!planTask.validationFeedback) {
          const prev = history.at(-1)
          planTask.validationFeedback = {
            ...(prev ? { rejectedAction: describe(prev) } : {}),
            reason:
              prev?.name === 'click'
                ? 'The previous click (' +
                  describe(prev) +
                  ') produced no visible change on the screen. If you clicked a text input to focus it, emit primary+a (if replacing) and type directly without clicking it again; otherwise adjust your coordinates or try another control (put any coordinate-adjustment explanation in "note", never in "review").'
                : 'The previous action (' +
                  (prev ? describe(prev) : 'input') +
                  ') produced no visible change on the screen. Try a different control, adjusted coordinates, or another key, or explain why you are blocked.',
          }
        }
      }
      if (task.inputAt != null) host.timing?.('screenFeedback', task.inputAt)
      return sample
    },
  }
  let plan
  try {
    plan = await untilAbort(host.plan(planTask, signal), signal)
  } catch (error) {
    signal.throwIfAborted()
    if (isModelOutputError(error) && !turn.streaming && canRecoverValidation({ ...task, frame }, config)) {
      throw new StalePlan('validation', {
        data: {
          reason:
            error.message +
            ' Return ONLY valid minified JSON {"actions":[...]} with integer coordinates 0..1000 and allowed actions/keys.',
        },
        fallbackError: error,
      })
    }
    throw error
  }
  signal.throwIfAborted()
  turn.select(plan)
  const rawValidated = plan.map(action)
  let next
  if (
    adaptive &&
    !config.guide &&
    !task.local &&
    !task.flow &&
    !task.workflow &&
    turn?.watcher?.isStable?.() &&
    typeof turn.watcher.verifyBatch === 'function' &&
    rawValidated.length > 1
  ) {
    const stable = planStableBatch(rawValidated, {
      pageStable: true,
      approved: (step) =>
        evaluateApproval(step, config, {
          focus,
          local: task.local,
          external: task.external,
          voice: Boolean(task.voice),
          live: false,
          flow: Boolean(task.flow || task.workflow),
          workflow: Boolean(task.workflow),
          sameApprovedFocus: task.approvedFocus === focus && focus != null,
        }).autoAllowed,
      guide: config.guide,
      live: false,
      flow: Boolean(task.flow),
      local: Boolean(task.local),
      workflow: Boolean(task.workflow),
      stalled: Boolean(task.progress?.stallEpisode?.suggested),
      uncertain: Boolean(task.progress?.uncertain),
    })
    if (stable?.merged && stable.actions?.length > 1) {
      turn.verifyBatch = turn.watcher.verifyBatch
      next = modelBatch(stable.actions, false, before, frame, unchangedTurn)
      if (before != null && (frame == null || (frame === before && !unchangedTurn)) && next.some(isInput))
        throw Error('未观察到界面变化，无法确认操作结果，请检查屏幕')
    }
  }
  next ??= modelBatch(rawValidated, adaptive && !config.guide, before, frame, unchangedTurn)
  task.adaptive = adaptive
  task.unchangedTurn = unchangedTurn
  task.focus = focus
  task.frame = frame
  task.inputAt = null
  return next
}

function buildRecordedStep(a, approvalContext, cfg) {
  const target =
    approvalContext.axBinding?.name ||
    approvalContext.axCandidate?.name ||
    approvalContext.observedLabel ||
    approvalContext.ocrTarget ||
    approvalContext.axFocusedControl?.name ||
    approvalContext.verifiedTarget?.label ||
    ''
  const role =
    approvalContext.axBinding?.role ||
    approvalContext.axCandidate?.role ||
    approvalContext.axFocusedControl?.role ||
    approvalContext.verifiedTarget?.role ||
    ''
  const subrole =
    approvalContext.axBinding?.subrole ||
    approvalContext.axFocusedControl?.subrole ||
    approvalContext.verifiedTarget?.subrole ||
    ''
  const context =
    approvalContext.axBinding?.context ||
    approvalContext.axCandidate?.context ||
    approvalContext.axFocusedControl?.context ||
    ''
  const sensitive = Boolean(
    approvalContext.sensitiveFocused ||
      approvalContext.protectedHit ||
      isSensitiveRole(role, subrole) ||
      isSensitiveLabel(target) ||
      isSensitiveLabel(context) ||
      (a.name === 'type' && containsSecretOrSensitive(a.text)) ||
      (a.messageReview &&
        (containsSecretOrSensitive(a.messageReview.text) ||
          containsSecretOrSensitive(a.messageReview.recipient) ||
          isSensitiveLabel(a.messageReview.recipient))),
  )
  if (sensitive) return { name: a.name, sensitiveFocused: true }
  const positionedScroll = cfg.desktop && a.name === 'scroll' && a.x != null
  const recordedTarget = positionedScroll ? approvalContext.observedLabel || approvalContext.ocrTarget : target
  return {
    name: a.name,
    ...(recordedTarget ? { target: recordedTarget } : {}),
    ...(!positionedScroll && role ? { role } : {}),
    ...(!positionedScroll && context ? { context } : {}),
    ...(a.expectedEffect ? { expectedEffect: a.expectedEffect } : {}),
    ...(a.x != null && a.y != null ? { relativePos: { x: a.x, y: a.y } } : {}),
    ...(a.x2 != null && a.y2 != null ? { relativeEnd: { x: a.x2, y: a.y2 } } : {}),
    ...(a.text !== undefined ? { text: a.text } : {}),
    ...(a.key !== undefined ? { key: a.key } : {}),
    ...(a.dy !== undefined ? { dy: a.dy } : {}),
    ...(a.dx !== undefined ? { dx: a.dx } : {}),
    ...(a.ms !== undefined ? { ms: a.ms } : {}),
    ...(a.color !== undefined ? { color: a.color } : {}),
    ...(a.shape !== undefined ? { shape: a.shape } : {}),
    ...(a.width !== undefined ? { width: a.width } : {}),
    ...(a.height !== undefined ? { height: a.height } : {}),
    ...(a.label !== undefined ? { label: a.label } : {}),
    ...(a.messageReview ? { messageReview: { ...a.messageReview } } : {}),
  }
}

const SUBSTANTIVE_WORKFLOW_ACTIONS = new Set([
  'click',
  'doubleClick',
  'rightClick',
  'drag',
  'type',
  'key',
])

export function hasSubstantiveWorkflowSteps(steps) {
  return Array.isArray(steps) && steps.some((s) => !s?.sensitiveFocused && SUBSTANTIVE_WORKFLOW_ACTIONS.has(s?.name))
}

export function isMultiSentenceSummary(text) {
  if (typeof text !== 'string') return false
  const s = text.trim()
  if (!s) return false
  if (s.includes('\n') || s.length >= 64) return true
  const sentences = s
    .split(/[。！？!?；;]+|\.\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  return sentences.length >= 2
}

export class Session {
  constructor(
    host,
    publish,
    {
      countdownMs = COUNTDOWN_MS,
      revisionWaitMs = REVISION_WAIT_MS,
      answerTimeoutMs = 5000,
      classifyFollowUpTimeoutMs = 3000,
      roundsPerCheckpoint = ROUNDS_PER_CHECKPOINT,
      maxRounds = MAX_ROUNDS,
      stepsPerCheckpoint = STEPS_PER_CHECKPOINT,
      maxSteps = MAX_STEPS,
    } = {},
  ) {
    this.host = host
    this.publish = publish
    this.countdownMs = countdownMs
    this.revisionWaitMs = revisionWaitMs
    this.answerTimeoutMs = answerTimeoutMs
    this.classifyFollowUpTimeoutMs = classifyFollowUpTimeoutMs
    this.roundsPerCheckpoint = roundsPerCheckpoint
    this.maxRounds = maxRounds
    this.stepsPerCheckpoint = stepsPerCheckpoint
    this.maxSteps = maxSteps
    this.config = { ...defaults }
    this.state = { phase: 'idle', text: '', step: 0 }
    this.memory = []
    this.lastCompletedTask = null
    this.workflowPatterns = new Map()
    this.seq = 0
    this.escAt = -Infinity
  }

  observeFocus(focus, noForeground = false) {
    if (this.lastFocus !== undefined && focus !== this.lastFocus) {
      this.host.invalidateControlNumbers?.('focus_changed')
    }
    this.lastFocus = focus
    if (!this.task) return
    const prev = this.task.lastObservedFocus !== undefined ? this.task.lastObservedFocus : this.task.focus
    if (prev !== undefined && focus !== prev) {
      this.task.focusEpoch = (this.task.focusEpoch ?? 0) + 1
      if (this.task.voiceSendEligible && justTypedDraft(this.task.history)) this.task.voiceSendEligible = false
      this.task.verifiedTarget = null
    }
    if (focus === null) {
      if (!noForeground) this.task.emptyForegroundEpoch = undefined
      else if (prev !== null) this.task.emptyForegroundEpoch = this.task.focusEpoch
    }
    this.task.lastObservedFocus = focus
    if (this.task.approvedFocus != null && this.task.approvedFocus !== focus) this.#setApprovedFocus()
  }

  #revisionTimer = null

  #clearRevisionTimer() {
    if (this.#revisionTimer) {
      clearTimeout(this.#revisionTimer)
      this.#revisionTimer = null
    }
  }

  #setApprovedFocus(focus) {
    this.task.approvedFocus = focus
    const name = focus == null ? undefined : focusName(this.host, focus)
    if (this.state.approvedApp === name) return
    const { approvedApp, ...state } = this.state
    if (name) state.approvedApp = name
    this.state = state
    this.publish(state)
  }

  update(phase, text, extra = {}) {
    if (phase === 'paused' && this.config.reviseGoal && canReviseTask(this.task)) extra.canRevise = true
    if (phase === 'paused' && this.task?.goal && extra.runningTaskTitle === undefined)
      extra.runningTaskTitle = this.task.displayGoal || this.task.goal
    const pauseMeta =
      phase === 'paused'
        ? {
            reason: extra.pauseReason ?? text,
            nextStep: extra.workflowPause?.candidates?.length ? 'choose-target' : extra.nextStep,
          }
        : { nextStep: extra.nextStep }
    this.task?.activity.change(phase, extra.kind, pauseMeta)
    if (this.task) {
      if (['paused', 'done', 'error', 'idle'].includes(phase)) {
        this.task.activity.interruptStep()
        extra.report = this.task.activity.report()
      }
      if (typeof this.task.activity.snapshot === 'function') {
        extra.progress = this.task.activity.snapshot({
          text,
          followUp: Boolean(extra.followUp),
          answer: extra.answer,
          verified: extra.verified,
          unverified: extra.unverified,
          dryRun: Boolean(this.config.dryRun),
          recovery: extra.recovery ?? null,
        })
      }
    }
    if (this.task?.approvedFocus != null && this.state.approvedApp) extra.approvedApp = this.state.approvedApp
    if (extra.report?.budget && phase === 'done') text += ' · ' + extra.report.budget
    this.state = { phase, text, step: this.task?.history.length ?? 0, ...extra }
    this.publish(this.state)
  }

  async changeControlNumbers(actionName) {
    if (this.task || this.approval) return { ok: false, reason: 'busy' }
    const op = actionName === 'show' || actionName === 'hide' ? actionName : 'toggle'
    const controller = new AbortController()
    this.numberRequest?.abort()
    this.numberRequest = controller
    let result
    try {
      result = await this.host.controlNumbers(op, controller.signal)
    } catch (error) {
      result = { ok: false, message: error.message }
    }
    if (controller.signal.aborted) return { ok: false, reason: 'superseded' }
    this.numberRequest = null
    if (result.message && !this.task && !this.approval) {
      this.update(result.ok ? 'done' : 'error', result.message)
    }
    return result
  }

  interrupt(reason = 'cancelled') {
    this.cancelAnswer()
    this.cancelClassify()
    this.numberRequest?.abort()
    this.numberRequest = null
    if (this.task) {
      this.task.voiceSendEligible = false
      const keepRecovery =
        (reason === 'takeover' || reason === 'revise' || reason === 'revise-wait') &&
        Boolean(this.task.inputInFlight || this.task.interruptedInput)
      if (!keepRecovery) {
        const token = this.task.interruptedInput?.token ?? this.task.inputRecoveryToken
        if (token != null) this.host.releaseInputRecovery?.(token)
        this.task.interruptedInput = null
        this.task.inputRecoveryToken = null
        this.task.inputRecoveryAuth = null
      }
      if (keepRecovery && this.task.inputInFlight && this.task.dispatchedAction && !this.task.interruptedInput) {
        this.task.interruptedInput = {
          action: this.task.dispatchedAction,
          progress: this.task.inputProgress ? { ...this.task.inputProgress } : null,
          focus: this.task.dispatchedFocus,
          token: this.task.inputRecoveryToken,
          authorization: this.task.inputRecoveryAuth,
          settled: this.task.dispatchedSettled === true,
        }
      }
      if (this.task.localControlAction) this.host.invalidateControlNumbers?.(reason)
      this.task.axContext?.invalidate()
      this.task.axContext = null
      this.task.verifiedTarget = null
      this.task.turn?.abort()
      this.task.turn = null
      this.task.reviewer = null
      this.task.progress?.invalidate?.()
      this.#setApprovedFocus()
    }
    this.approval?.clear?.()
    this.approval = null
    this.#clearRevisionTimer()
    this.controller?.abort()
    this.controller = null
    if (this.voiceHold) {
      this.voiceHold.wake()
      this.voiceHold = null
    }
    if (reason !== 'takeover') this.host.onYieldInvalidate?.(reason)
    this.host.cancel?.(reason)
  }

  stop(message = '已停止', reason = 'cancelled') {
    this.scroll = null
    this.host.onYieldInvalidate?.(reason)
    this.interrupt(reason)
    this.update('idle', message)
    this.task = null
  }

  forget({ silent = false } = {}) {
    this.stop(silent ? '' : '已重置记忆', 'cancelled')
    this.memory.length = 0
    this.workflowPatterns.clear()
    this.lastCompletedTask = null
    this.host.invalidateControlNumbers?.('reset')
    this.host.forget?.()
  }

  escape(now = performance.now()) {
    this.host.invalidateControlNumbers?.('escape')
    if (now - this.escAt <= 1000 && now >= this.escAt) {
      this.escAt = -Infinity
      this.stop('', 'escape')
      this.host.exit?.()
      return
    }
    this.escAt = now
    this.stop('再按一次 Esc 收起', 'escape')
  }

  async observeRegion(observe) {
    if (this.task || this.approval) throw Error('请先停止当前任务')
    const controller = (this.controller = new AbortController())
    const task = (this.task = {
      activity: new Activity(),
      local: true,
      external: true,
      observing: true,
      goal: '选区提醒',
      history: [],
      pending: [],
      rounds: 0,
    })
    task.activity.route = 'local'
    this.update('running', '本机正在观察选区，最长 10 分钟，可随时停止')
    try {
      const result = await observe(controller.signal)
      if (!controller.signal.aborted) this.update('done', result)
    } catch (error) {
      if (!controller.signal.aborted) this.update('error', error.message)
    } finally {
      if (this.task === task) this.task = this.controller = null
    }
  }

  takeOver(reason = '已由你接管', { voiceBargeIn = false } = {}) {
    if (this.task && !voiceBargeIn) this.task.voiceBargeIn = false
    if (!this.controller || !this.task) return false
    if (this.task.pointing) {
      this.stop(reason, 'takeover')
      return true
    }
    if (this.task.observing) {
      this.stop('已停止选区提醒')
      return false
    }
    this.task.pausedDuring = this.state.phase
    this.task.voiceBargeIn = Boolean(voiceBargeIn)
    this.task.activity?.takeOver?.(reason)
    this.interrupt('takeover')
    this.update('paused', reason)
    return true
  }

  holdVoiceInput(owner) {
    if (!this.controller || !this.task) return
    if (this.task.recovering) return this.takeOver('语音已中断输入恢复，请检查后继续')
    this.task.voiceEpoch = (this.task.voiceEpoch ?? 0) + 1
    const release = new AbortController()
    const previous = this.voiceHold
    const hold = (this.voiceHold = { task: this.task, owner, signal: release.signal, wake: () => release.abort() })
    previous?.wake()
    const dispatch = this.task.dispatch
    if (dispatch && (!owner || dispatch.owner !== owner)) {
      dispatch.controller.abort(Error('指令未确认，已暂停操作'))
    }
    return () => {
      if (this.voiceHold === hold) this.voiceHold = null
      release.abort()
    }
  }

  async waitForVoiceInput(task, signal) {
    while (this.voiceHold?.task === task && !this.voiceHold.signal.aborted) {
      signal.throwIfAborted()
      const pending = AbortSignal.any([signal, this.voiceHold.signal])
      await new Promise((resolve) => pending.addEventListener('abort', resolve, { once: true }))
    }
    signal.throwIfAborted()
  }

  resume() {
    if (this.state.phase !== 'paused' || !this.task) return
    if (this.task.activity?.budget?.blocked) {
      this.update('paused', this.task.activity.budget.summary + ' · 请先调整 /budget')
      return
    }
    this.cancelAnswer()
    this.cancelClassify()
    this.task.pausedDuring = undefined
    this.task.voiceBargeIn = false
    if (this.task.awaitingRevision) return this.stop('修改未完成，请重新下令')
    if (this.task.external) return this.stop('外部操作已中断，请重新下令')
    if (this.task.flow?.closed && !this.task.flow.finalText) return this.stop('语音步骤已中断，请重新下令')
    if (this.task.flow?.closed) {
      this.task.goal = this.task.flow.finalText
      this.task.flow = null
    }
    if (this.task.interruptedInput || this.task.inputInFlight) {
      return this.recoverInterruptedInput()
    }
    if (this.task.checkpoint) {
      if (Math.max(this.task.rounds, this.task.spentRounds ?? 0) >= this.task.roundLimit) {
        this.task.roundLimit = Math.min(this.maxRounds, this.task.roundLimit + this.roundsPerCheckpoint)
      }
      if (Math.max(this.task.history.length, this.task.spentSteps ?? 0) >= this.task.stepLimit) {
        this.task.stepLimit = Math.min(this.maxSteps, this.task.stepLimit + this.stepsPerCheckpoint)
      }
      this.task.checkpoint = null
    }
    if (this.task.workflow) {
      this.task.workflow.disambiguation = null
    }
    if (!this.task.local) this.task.pending = []
    return this.advance()
  }

  async recoverInterruptedInput({ allowActive = false } = {}) {
    const task = this.task
    if (!task || (!allowActive && this.state.phase !== 'paused') || task.recovering) return
    const interrupted = task.interruptedInput
    if (!interrupted?.settled || !interrupted.action) {
      this.update('paused', '原操作结果尚未确认，请检查后继续', { recovery: { status: 'uncertain' } })
      return
    }
    if (
      interrupted.action.name !== 'type' ||
      !interrupted.token ||
      interrupted.authorization?.granted !== true ||
      typeof this.host.checkInputRecovery !== 'function'
    ) {
      this.update('paused', '无法核验原操作，请检查后停止并重新下令', { recovery: { status: 'uncertain' } })
      return
    }
    task.recovering = true
    const controller = (this.controller = new AbortController())
    try {
      const evidence = await untilAbort(
        this.host.checkInputRecovery(interrupted, controller.signal),
        controller.signal,
      )
      controller.signal.throwIfAborted()
      if (this.task !== task || (!allowActive && this.state.phase !== 'paused')) return
      if (evidence?.status === 'prefix' && Number.isInteger(evidence.prefixLength)) {
        if (interrupted.suffixSuperseded) {
          this.update('paused', '指令已更改，请核对已执行的步骤', { recovery: { status: 'uncertain' } })
          return
        }
        const chars = Array.from(interrupted.action.text)
        const prefixLength = evidence.prefixLength
        if (prefixLength <= 0 || prefixLength >= chars.length) {
          this.update('paused', '输入前缀无法确认，请检查或接管', { recovery: { status: 'uncertain' } })
          return
        }
        const suffix = chars.slice(prefixLength).join('')
        await untilAbort(
          this.ask({ name: 'type', text: suffix, review: '只补输经核验缺少的文字' }, controller.signal, {
            required: true,
            countdownAllowed: false,
            recoveryApproval: true,
          }),
          controller.signal,
        )
        controller.signal.throwIfAborted()
        if (this.task !== task) return
        if (!this.config.desktop) throw Error('桌面控制已退出')
        const assertTarget = () => {
          controller.signal.throwIfAborted()
          if (this.task !== task || this.host.focusToken?.() !== interrupted.focus) throw Error('输入目标已变化')
        }
        const verifyPrefix = async () => {
          assertTarget()
          const fresh = await untilAbort(
            this.host.checkInputRecovery(interrupted, controller.signal),
            controller.signal,
          )
          assertTarget()
          if (fresh?.status !== 'prefix' || fresh.prefixLength !== prefixLength) throw Error('输入位置已变化')
        }
        interrupted.settled = false
        try {
          await this.host.perform(
            { name: 'type', text: suffix },
            { ...this.config },
            controller.signal,
            assertTarget,
            verifyPrefix,
          )
        } finally {
          interrupted.settled = true
        }
        controller.signal.throwIfAborted()
        const after = await untilAbort(
          this.host.checkInputRecovery(interrupted, controller.signal),
          controller.signal,
        )
        controller.signal.throwIfAborted()
        if (after?.status !== 'complete') {
          this.update('paused', '补输结果尚未核实，请检查或接管', { recovery: { status: 'uncertain' } })
          return
        }
      } else if (evidence?.status !== 'complete') {
        this.update('paused', '原操作仍需人工核对', { recovery: { status: 'uncertain' } })
        return
      }
      const recovered = task.activity.timeline.at(-1)
      if (recovered?.kind === 'type') recovered.outcome = 'verified'
      task.history.push(interrupted.action)
      task.spentSteps = (task.spentSteps ?? 0) + 1
      task.recoveredVerified = true
      task.previousSend = false
      task.sensitiveDraft ||=
        needsDraftReview(interrupted.action.text) || needsDraftReview(justTypedDraft(task.history, true))
      task.inputInFlight = null
      task.inputProgress = null
      task.unresolvedInput = null
      if (interrupted.token != null) this.host.releaseInputRecovery?.(interrupted.token)
      task.inputRecoveryToken = null
      task.inputRecoveryAuth = null
      task.interruptedInput = null
      task.dispatchedAction = null
      task.dispatchedFocus = null
      if (task.local && task.pending.some((step) => step.name !== 'done'))
        return this.stop('输入已核验，后续操作请重新下令')
      task.pending = task.local ? [{ name: 'done', text: '输入已核验' }] : []
      task.turn?.abort()
      task.turn = null
      task.priorEvidence = null
      task.evidence = null
      task.frame = null
      task.unchangedConsecutive = 0
      this.controller = null
      return this.advance()
    } catch {
      if (!controller.signal.aborted && this.task === task)
        this.update('paused', '核验失败，请检查或接管', { recovery: { status: 'uncertain' } })
    } finally {
      if (this.controller === controller) this.controller = null
      task.recovering = false
    }
  }

  resolveWorkflowDisambiguation(candidateId) {
    const wf = this.task?.workflow
    if (this.state.phase !== 'paused' || !wf?.disambiguation) return
    const picked = wf.disambiguation.candidates.find((c) => c.id === candidateId)
    if (!picked) throw Error('所选控件不在候选列表中')
    wf.selectedCandidate = picked
    wf.disambiguation = null
    return this.resume()
  }

  review(id, accept, { verifyInput = false } = {}) {
    if (!this.approval || this.approval.id !== id) return
    if (!accept) {
      return this.stop('已取消操作', 'user_rejected')
    }
    const { resolve, verifyInputAvailable } = this.approval
    this.approval = null
    resolve({ verifyInput: verifyInputAvailable && verifyInput === true, approvalId: id })
  }

  ask(a, signal, { grouped, required, messageReview, recoveryApproval, countdownAllowed = true, reviewReason = '' } = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const verifyInputAvailable =
        a.name === 'type' &&
        this.config.desktop &&
        !this.config.dryRun &&
        !this.config.guide &&
        !grouped &&
        !recoveryApproval &&
        !this.task?.external &&
        !this.task?.workflow &&
        !this.task?.flow &&
        !messageReview &&
        !this.task?.axContext?.sensitiveFocused &&
        !containsSecretOrSensitive(a.text) &&
        !needsDraftReview(a.text) &&
        typeof this.host.captureInputRecovery === 'function'
      const countdownMs =
        !verifyInputAvailable && !required && countdownAllowed && canCountdown(a, this.config) ? this.countdownMs : 0
      let timer = null
      const clear = () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
      }
      const cancel = () => {
        clear()
        if (this.approval?.id === id) this.approval = null
        reject(signal.reason)
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.approval = {
        id,
        verifyInputAvailable,
        clear,
        resolve(value) {
          clear()
          signal.removeEventListener('abort', cancel)
          resolve(value)
        },
      }
      if (this.task?.pointing) {
        timer = setTimeout(() => {
          if (this.approval?.id === id) this.stop('指向操作确认已过期，请重新指向后再说一次')
        }, 60_000)
      } else if (countdownMs > 0) {
        timer = setTimeout(() => this.review(id, true), countdownMs)
      }
      const title = messageReview
        ? '确认发送消息'
        : this.task?.localControlAction && a.note
          ? describe(a) + ' · ' + a.note
          : describe(a)
      if (!recoveryApproval) this.task?.activity.propose?.(a.name)
      this.update('review', title, {
        id,
        review: a.review || reviewReason || '',
        countdownMs,
        ...(verifyInputAvailable && { verifyInputAvailable: true }),
        ...(grouped && { taskReview: true, kind: a.name }),
        ...(messageReview && { messageReview }),
      })
    })
  }

  isFollowUp(text) {
    if (!this.task || typeof text !== 'string') return false
    text = text.trim()
    return this.state.phase === 'paused' || Boolean(followUpKind(text))
  }

  answerDiscardedQuestion(text) {
    if (!this.task || !text || text.length > 2500) return
    const kind = followUpKind(text.trim())
    if (['why', 'status', 'screen'].includes(kind)) return this.#answerPaused(kind, text)
  }

  #answer = null
  #classify = null

  cancelClassify() {
    this.#classify?.abort()
    this.#classify = null
  }

  async #classifyPausedFollowUp(task, text, options) {
    this.cancelAnswer()
    const paused = this.state
    const controller = (this.#classify = new AbortController())
    const timeout = setTimeout(() => controller.abort(), this.classifyFollowUpTimeoutMs)
    let decision
    try {
      const raw = await untilAbort(
        this.host.classifyFollowUp(
          {
            runningTaskTitle: paused.runningTaskTitle,
            revisions: task.revisions?.slice() ?? [],
            utterance: text,
          },
          controller.signal,
        ),
        controller.signal,
      )
      if (!controller.signal.aborted) decision = validateFollowUpDecision(raw)
    } catch {} finally {
      clearTimeout(timeout)
    }
    if (this.#classify !== controller) return
    this.#classify = null
    if (this.task !== task || this.state !== paused || this.state.phase !== 'paused') return
    if (!decision || decision.choice === 'wait') return this.#answerPaused('clarify', text)
    if (decision.choice === 'interrupt') return this.stop()
    return this.#submit(text, options, decision)
  }

  cancelAnswer() {
    this.#answer?.abort()
    this.#answer = null
  }

  async #answerPaused(kind, text) {
    this.takeOver()
    const task = this.task
    if (!task || this.state.phase !== 'paused') return
    task.voiceBargeIn = false
    this.cancelAnswer()
    this.cancelClassify()
    if (task.awaitingRevision && (kind !== 'clarify' || /[?？]$/.test(text))) {
      this.#clearRevisionTimer()
      task.awaitingRevision = false
    }
    const zh = /\p{Script=Han}/u.test(text)
    const progress = progressOf(task, this.config.dryRun)
    const show = (answer) => {
      const { awaitingRevision, ...state } = this.state
      this.state = { ...state, text: answer, followUp: true }
      if (task.awaitingRevision) this.state.awaitingRevision = true
      this.publish(this.state)
    }
    if (kind !== 'why') return show(localReply(kind, progress, zh, this.state.canRevise))
    const controller = (this.#answer = new AbortController())
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.answerTimeoutMs)])
    const config = this.config
    const { displayId, region } = config
    let answer
    try {
      const provider = canReviseTask(task) && !config.dryRun ? this.host.answerQuestion : undefined
      answer = await untilAbort(explain(provider, progress, signal, zh), signal)
      signal.throwIfAborted()
    } catch {
      answer = zh ? '暂时无法解释，任务仍已暂停。' : 'Explanation unavailable. The task is still paused.'
    }
    if (this.#answer !== controller) return
    this.#answer = null
    if (this.task !== task || this.state.phase !== 'paused' || this.config !== config) return
    if (config.displayId === displayId && config.region === region) show(answer)
  }

  budgetCommand(options) {
    if (options.goal) {
      if (this.task) throw Error('请先停止当前任务')
      return this.submit(options.goal, { budget: options })
    }
    const budget = this.task?.activity?.budget
    if (!budget?.blocked || this.state.phase !== 'paused') throw Error('请输入新任务或在预算暂停时调整上限')
    budget.change(options)
    return this.resume()
  }

  submit(text, options = {}) {
    this.cancelClassify()
    return this.#submit(text, options)
  }

  #submit(text, options, decision) {
    const { voice = false, voiceActivity, flow, route, budget, displayGoal, historyLabel } = options
    text = text.trim()
    const command = options.command?.trim() || text
    const paused = this.task && this.state.phase === 'paused'
    if (!text || text.length > 2500)
      return paused ? this.#answerPaused('clarify', text) : this.stop('请输入 1 到 2500 个字符')
    if (/^(停止|停下|取消|stop|cancel)[。.!！]?$/i.test(text)) return this.stop()
    if (!this.task && !flow) {
      const grid = this.host.gridCommand?.(text)
      if (grid != null) return grid
    }
    if (paused && /^(继续|resume)[。.!！]?$/i.test(text)) return this.resume()
    if (this.task) {
      const kind = followUpKind(text)
      if (kind === 'pause') {
        const result = this.takeOver()
        if (this.task?.interruptedInput && (this.task.awaitingRevision || goalCorrection(text)))
          this.task.interruptedInput.suffixSuperseded = true
        return result
      }
      if (kind) return this.#answerPaused(kind, text)
    }
    if (
      !paused &&
      ((this.config.desktop && withdrawnAddress(command)) ||
        ((this.config.mode === 'local' || (voice && this.config.incremental)) && withdrawn(command)))
    )
      return this.stop()
    const prev = this.task
    const replacement = paused && newTask.exec(text)
    const awaitingRevision = Boolean(prev?.awaitingRevision && !replacement)
    if (
      awaitingRevision &&
      /^(?:[a-z]+|\p{Script=Han}{1,3})[.!。！]?$/iu.test(text) &&
      !/(?:\b(?:choose|select|pick)\b|选择|选中)/i.test(prev.goal) &&
      goalCorrection(text) === undefined
    )
      return this.#answerPaused('clarify', text)
    const draft =
      paused && /^(?:(?:leave|keep) (?:it|this) as a draft|(?:只|先)?(?:存为|保留为|保存为|留作)草稿)[。.!！]?$/i.test(text)
    let correction = this.config.reviseGoal
      ? (goalCorrection(text) ?? (draft || (!paused && route === 'revise') || awaitingRevision ? text : undefined))
      : undefined
    const directReplace =
      paused &&
      ((voice && route === 'replace' && Boolean(prev?.voiceBargeIn)) ||
        (!voice && options.replacePaused === true)) &&
      !prev?.awaitingRevision
    if (paused && correction === undefined) {
      if (replacement) text = replacement[1]
      else if (!directReplace && decision?.choice !== 'switch') {
        if (decision) {
          if (!this.state.canRevise || !this.config.reviseGoal || !canReviseTask(prev))
            return this.#answerPaused('clarify', text)
          correction = formatFollowUpRevision(prev.goal, decision.choice, text, decision.mergedText)
          if (!correction || (!decision.mergedText && correction === text)) return this.#answerPaused('clarify', text)
        } else if (prev.goal && typeof this.host.classifyFollowUp === 'function') {
          return this.#classifyPausedFollowUp(prev, text, options)
        } else return this.#answerPaused('clarify', text)
      }
    }
    if (paused || (prev && this.state.phase === 'review')) {
      const request = correction ?? text
      if (withdrawnAddress(request) || withdrawn(changeIntent(request))) {
        if (correction && prev.interruptedInput) prev.interruptedInput.suffixSuperseded = true
        return this.#answerPaused('clarify', text)
      }
    }
    let goal = text
    let revisions
    if (correction !== undefined) {
      const canRevise = canReviseTask(prev)
      if (!correction) {
        if (!canRevise) return this.stop('请在原窗口修改进行中的任务，或输入完整要求')
        this.interrupt('revise-wait')
        prev.pending = []
        prev.voiceBargeIn = false
        prev.awaitingRevision = true
        this.task = prev
        this.update('paused', '请说出修改后的要求，或说“取消”停止', { awaitingRevision: true })
        if (this.revisionWaitMs > 0) {
          this.#revisionTimer = setTimeout(() => {
            if (this.task === prev && prev.awaitingRevision) {
              this.stop('修改已超时，已停止原任务', 'timeout')
            }
          }, this.revisionWaitMs)
          this.#revisionTimer.unref?.()
        }
        return
      }
      if (!canRevise) return this.stop('请在原窗口修改进行中的任务，或输入完整要求')
      prev.awaitingRevision = false
      goal = prev.goal
      revisions = normalizeRevisions([...(prev.revisions ?? []), correction])
      if (JSON.stringify(modelGoal(goal, revisions)).length > 2500)
        return this.stop('改口后的任务太长，请重新输入完整要求')
    }
    this.interrupt(revisions ? 'revise' : 'superseded')
    if (prev && !revisions) this.remember(prev, '已被新指令打断')
    const previous = this.scroll
    this.scroll = null
    const navigation =
      (this.host.openAddress || this.config.dryRun) &&
      this.config.desktop &&
      !this.config.guide &&
      this.config.quick !== false &&
      !revisions &&
      !flow?.started
        ? browserAddress(goal)
        : null
    const carriedHistory = revisions ? prev.history.slice(-MAX_CARRIED_HISTORY) : []
    const carriedMilestones = revisions
      ? compactHistoryMilestones({
          history: prev.history,
          priorMilestones: prev.compactedMilestones,
          keepRecent: MAX_CARRIED_HISTORY,
          stepOffset: historyStepOffset(prev),
        })
      : []
    const carriedSteps = revisions && prev.recordedSteps ? prev.recordedSteps.slice(-MAX_CARRIED_HISTORY) : []
    const carriedSettled = revisions ? (prev.settledRounds ?? 0) : 0
    const carriedRounds = revisions && prev.history.length > 0 ? prev.rounds : 0
    const carriedSpentRounds = revisions ? (prev.spentRounds ?? prev.rounds ?? 0) : 0
    const carriedSpentSteps = revisions ? (prev.spentSteps ?? prev.history.length) : 0
    const unresolvedInput = revisions
      ? prev.inputInFlight
        ? String(prev.inputInFlight)
        : prev.unresolvedInput
      : undefined
    const carriedInterrupted = revisions && prev.interruptedInput ? prev.interruptedInput : null
    if (carriedInterrupted && !keepsInterruptedText(correction)) carriedInterrupted.suffixSuperseded = true
    const carriedInputInFlight = revisions ? (prev.inputInFlight ?? null) : null
    const carriedInputProgress = revisions && prev.inputProgress ? { ...prev.inputProgress } : null
    const carriedRecoveryToken = revisions ? (prev.inputRecoveryToken ?? carriedInterrupted?.token ?? null) : null
    const carriedRecoveryAuth =
      revisions ? (prev.inputRecoveryAuth ?? carriedInterrupted?.authorization ?? null) : null
    this.task = {
      activity: (voice && !revisions && !navigation && voiceActivity) || new Activity(),
      goal,
      ...(displayGoal ? { displayGoal: String(displayGoal).slice(0, 120) } : {}),
      ...(historyLabel ? { historyLabel: String(historyLabel).slice(0, 120) } : {}),
      revisions,
      ...(revisions && prev.skipMemory ? { skipMemory: true } : {}),
      progress: createTaskProgress(),
      revisionTarget: revisions ? prev.revisionTarget : undefined,
      ...(revisions && { revisionTargetVerified: false }),
      ...(revisions && prev.axLabels?.size ? { axLabels: new Set(prev.axLabels) } : {}),
      ...(unresolvedInput && { unresolvedInput }),
      ...(carriedInterrupted && { interruptedInput: carriedInterrupted }),
      ...(carriedInputInFlight && { inputInFlight: carriedInputInFlight }),
      ...(carriedInputProgress && { inputProgress: carriedInputProgress }),
      ...(carriedRecoveryToken != null && { inputRecoveryToken: carriedRecoveryToken }),
      ...(carriedRecoveryAuth && { inputRecoveryAuth: carriedRecoveryAuth }),
      voice: Boolean(voice),
      voiceSendEligible: Boolean(voice && !flow && !revisions && !navigation),
      flow: revisions || navigation ? undefined : flow,
      history: carriedHistory,
      ...(carriedMilestones.length ? { compactedMilestones: carriedMilestones } : {}),
      recordedSteps: carriedSteps,
      pending: [],
      rounds: carriedRounds,
      settledRounds: carriedSettled,
      spentRounds: carriedSpentRounds,
      spentSteps: carriedSpentSteps,
      roundLimit: revisions ? (prev.roundLimit ?? this.roundsPerCheckpoint) : this.roundsPerCheckpoint,
      stepLimit: revisions ? (prev.stepLimit ?? this.stepsPerCheckpoint) : this.stepsPerCheckpoint,
      checkpoint: null,
      local: this.config.mode === 'local' || !!navigation,
      ...(navigation && { navigation, external: true }),
    }
    if (budget) {
      const ledger = new TaskBudget(budget, (message, blocked) => {
        if (this.task?.activity?.budget !== ledger || !this.controller) return
        if (blocked) this.takeOver(message)
        else this.publish({ ...this.state, text: message })
      })
      this.task.activity.budget = ledger
    } else if (revisions && prev.activity.budget) this.task.activity.budget = prev.activity.budget
    if (revisions) {
      prev.activity.interruptStep()
      this.task.activity.timeline = prev.activity.report().timeline
      if (this.task.interruptedInput || this.task.inputInFlight) {
        return this.recoverInterruptedInput({ allowActive: true })
      }
    }
    return this.advance(previous)
  }

  submitLocalCommand(text, { onAccepted } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 2500) {
      throw Error('请输入 1 到 2500 个字符')
    }
    const plan = planLocal(text.trim())
    if (plan.length - 1 > 8) throw Error('每次必须提供 1 到 8 个动作')
    return this.#startExternal(plan, text, { onAccepted })
  }

  submitActions(list, goal = 'MCP action', options = {}) {
    if (!Array.isArray(list) || !list.length || list.length > 8) {
      throw Error('每次必须提供 1 到 8 个动作')
    }
    if (
      list.some(
        (item) =>
          item &&
          typeof item === 'object' &&
          (item[axTarget] !== undefined || item.target !== undefined || item.observationId !== undefined),
      )
    ) {
      throw Error('外部动作暂不支持无障碍目标标识')
    }
    const validated = list.map(action)
    if (validated.slice(0, -1).some((a) => a.name === 'done')) {
      throw Error('结束动作必须排在最后')
    }
    if (validated.at(-1).name !== 'done') validated.push({ name: 'done', text: '已完成' })
    if (validated.slice(0, -2).some((a) => a.name === 'movePanel'))
      throw Error('移动控制条后请重新观察屏幕再提交动作')
    return this.#startExternal(validated, goal, options)
  }

  async submitPointedControl(resolvePoint, gesture = 'click') {
    if (!this.config.desktop || !this.config.localAx || this.task) throw Error('请开启本地控件读取并结束当前任务')
    if (!this.config.pointAndSpeak) throw Error('请开启指向操作并结束当前任务')
    if (typeof resolvePoint !== 'function' || !['click', 'drag'].includes(gesture))
      throw Error('请先指向前台窗口中的可见控件，再按住快捷键说话')
    const goal = gesture === 'drag' ? '拖动鼠标指向的控件' : '点击鼠标指向的控件'
    return this.#startExternal(
      [{ name: 'locate', gesture, label: '鼠标指向的控件' }, { name: 'done', text: '已完成' }],
      goal,
      { resolveTarget: resolvePoint, voice: true, pointing: true },
    )
  }

  #startExternal(pending, goal, { onAccepted, prepare, assertTarget, checkClick, resolveTarget, voice = false, pointing = false }) {
    if (this.config.guide && pending.some((a) => !visibleOnly.has(a.name === 'locate' ? a.gesture : a.name))) {
      throw Error('仅标注模式下不能操作界面，请改用“圈出”或“指出”')
    }
    if (!resolveTarget && !this.config.localOcr && pending.some((a) => a.name === 'locate')) {
      throw Error('请在设置中启用本地文字定位')
    }
    onAccepted?.()
    const prev = this.task
    this.interrupt()
    if (prev) this.remember(prev, '已被新指令打断')
    this.scroll = null
    this.task = {
      activity: new Activity(),
      goal: String(goal || 'MCP action').slice(0, 200),
      voice,
      history: [],
      recordedSteps: [],
      pending,
      resolveTarget,
      pointing,
      prepare,
      assertTarget,
      checkClick,
      rounds: 1,
      roundLimit: this.roundsPerCheckpoint,
      stepLimit: this.stepsPerCheckpoint,
      checkpoint: null,
      local: true,
      external: true,
    }
    return this.advance()
  }

  submitWorkflow(workflowPlan, { voice = false } = {}) {
    if (!workflowPlan || typeof workflowPlan !== 'object' || !Array.isArray(workflowPlan.steps) || !workflowPlan.steps.length) {
      throw Error('工作流缺少可执行步骤')
    }
    const prev = this.task
    this.interrupt('superseded')
    if (prev) this.remember(prev, '已被新指令打断')
    this.scroll = null
    const wfName = String(workflowPlan.name || '工作流').slice(0, 80)
    this.task = {
      activity: new Activity(),
      goal: String(workflowPlan.goal || '工作流 · ' + wfName).slice(0, 200),
      voice: Boolean(voice),
      flow: true,
      workflow: {
        id: String(workflowPlan.id || ''),
        name: wfName,
        appHint: workflowPlan.appHint,
        steps: workflowPlan.steps.slice(),
        index: 0,
        resolveStep: typeof workflowPlan.resolveStep === 'function' ? workflowPlan.resolveStep : null,
        verifyStep: typeof workflowPlan.verifyStep === 'function' ? workflowPlan.verifyStep : null,
        selectedCandidate: null,
        disambiguation: null,
        currentStep: null,
        currentControlLabel: '',
        currentMode: 'local',
        stepMeta: null,
        initialFocus: undefined,
        initialFocusName: '',
      },
      history: [],
      recordedSteps: [],
      pending: [],
      rounds: 0,
      roundLimit: Math.max(this.roundsPerCheckpoint, workflowPlan.steps.length + 2),
      stepLimit: Math.max(this.stepsPerCheckpoint, workflowPlan.steps.length + 2),
      checkpoint: null,
      local: false,
    }
    return this.advance()
  }

  remember(task, result) {
    if (task.skipMemory || task.external || task.workflow || (task.local && this.config.mode !== 'local')) return
    this.memory.push({
      goal: task.historyLabel || modelGoal(task.goal, task.revisions),
      actions: sharedHistory(task).slice(-5).map(describe),
      result: scrubAxText(result, task),
    })
    if (this.memory.length > 4) this.memory.shift()
  }

  async advance(previous) {
    const cfg = { ...this.config }
    const task = this.task
    task.runId = (task.runId ?? 0) + 1
    const controller = (this.controller = new AbortController())
    let stale = 0
    let progress = task.history.length
    task.dynamicBody = false
    task.dynamicTarget = false
    for (;;) {
      try {
        await this.runTask(task, cfg, previous, controller.signal)
        return
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof StalePlan && !task.inputInFlight) {
          task.activity.interruptStep()
          if (task.turn) {
            this.host.timing?.('planInterrupted', task.turn.started)
            this.host.timing?.('invalidated' + error.reason, task.turn.started)
          }
          task.axContext?.invalidate()
          task.axContext = null
          task.verifiedTarget = null
          task.turn?.abort(error)
          task.turn = null
          task.reviewer = null
          this.#setApprovedFocus()
          task.pending = []
          this.host.discardPlan?.(task)
          if (error.reason === 'focus') {
            return this.takeOver('目标窗口已切换，请确认后继续')
          }
          if (progress !== task.history.length) {
            stale = 0
            task.dynamicBody = false
            task.dynamicTarget = false
            progress = task.history.length
          }
          if (error.feedback) {
            if (task.validationFeedback) {
              error = error.feedback.fallbackError ?? Error('检测到连续重复的动作，请接管或换个说法')
            } else {
              task.validationFeedback = error.feedback.data
              task.activity.retry?.()
              continue
            }
          } else {
            const limit = error.reason === 'body' || error.reason === 'target' ? 8 : 2
            if (++stale <= limit) {
              if (error.reason === 'body') task.dynamicBody = true
              if (error.reason === 'target') task.dynamicTarget = true
              task.activity.retry?.()
              continue
            }
            error = Error(staleMessages[error.reason] ?? staleMessages.body, { cause: error })
          }
        }
        this.interrupt()
        this.update('error', scrubAxText(error.message || '操作中断', task))
        this.task = null
        return
      }
    }
  }

  async runTask(task, cfg, previous, parent) {
    if (task.prepare) {
      await untilAbort(task.prepare(parent), parent)
      parent.throwIfAborted()
      task.assertTarget?.()
    }
    if (task.navigation) {
      task.activity.route = 'local'
      if (cfg.dryRun) {
        const summary = '预演：打开网址 ' + task.navigation.url + '（未执行真实输入）'
        this.host.previewAnnotation?.({
          name: 'mark',
          x: 500,
          y: 500,
          shape: 'label',
          color: 'blue',
          label: '预演：打开网址',
          preview: true,
        })
        this.update('done', summary, { dryRun: true, executed: false })
        this.controller = this.task = null
        return
      }
      this.update('running', '正在打开网址', { kind: 'navigate' })
      while (this.voiceHold?.task === task) await this.waitForVoiceInput(task, parent)
      parent.throwIfAborted()
      await untilAbort(this.host.openAddress(task.navigation, parent), parent)
      parent.throwIfAborted()
      this.update('done', '已将网址交给浏览器')
      this.controller = this.task = null
      return
    }
    while (true) {
      parent.throwIfAborted()
      let signature
      if (!task.pending.length && task.turn) {
        const candidate = await task.turn.next()
        parent.throwIfAborted()
        if (candidate) task.pending.push(candidate)
        else {
          task.turn.abort()
          task.turn = null
        }
      }
      if (!task.pending.length && task.workflow) {
        await this.#planWorkflow(task, cfg, parent)
        parent.throwIfAborted()
      }
      if (!task.pending.length) {
        const planned = this.#planNext(task, cfg, previous, parent)
        const next = task.local ? planned : await planned
        parent.throwIfAborted()
        signature = this.#acceptPlan(task, cfg, next)
        parent.throwIfAborted()
      }
      const signal = task.turn?.signal ?? parent
      signal.throwIfAborted()
      let a = scrubAxAction(task.pending[0], task)
      if (a.name === 'controlNumbers') {
        task.skipMemory = true
        if (!cfg.desktop || typeof this.host.controlNumbers !== 'function') {
          throw Error('控件编号仅在桌面模式下可用，请先切换到桌面屏幕。')
        }
        const res = await untilAbort(this.host.controlNumbers(a.action, signal), signal)
        signal.throwIfAborted()
        if (!res?.ok) throw Error(res?.message || '无法使用控件编号')
        task.pending.shift()
        if (task.pending.length === 1 && task.pending[0].name === 'done' && res.message) {
          task.pending[0] = { name: 'done', text: res.message }
        }
        continue
      }
      if (a.name === 'app') {
        task.skipMemory = true
        if (!cfg.desktop || typeof this.host.runKnownApp !== 'function') {
          throw Error('应用打开或切换仅在桌面模式下可用')
        }
        const autoApproveApp = !cfg.guide && !cfg.dryRun && (cfg.askPolicy === 'turbo' || cfg.turbo === true)
        const res = await untilAbort(
          this.host.runKnownApp(a, {
            guide: Boolean(cfg.guide),
            dryRun: Boolean(cfg.dryRun),
            signal,
            approve: async (req, sig) => {
              if (autoApproveApp) return true
              await this.ask(req, sig, { required: true, countdownAllowed: false })
              return true
            },
          }),
          signal,
        )
        signal.throwIfAborted()
        task.pending.shift()
        if (res?.cancelled) {
          this.update('idle', '已取消应用操作')
          this.controller = this.task = null
          return
        }
        if (task.pending.length === 1 && task.pending[0].name === 'done' && res?.message) {
          task.pending[0] = { name: 'done', text: res.message }
        }
        continue
      }
      const previewControlTarget = (resolved, gesture) => {
        const item = resolved.item
        const drag = gesture === 'drag'
        const label =
          (cfg.dryRun ? '预演：' : '仅标注：') +
          describe({ name: gesture }) +
          (item?.number ? ' #' + item.number : '') +
          (drag ? ' ' + resolved.label : item?.name ? ' ' + item.name : '')
        const markAction = drag
          ? {
              name: 'arrow',
              x: resolved.action.x,
              y: resolved.action.y,
              x2: resolved.action.x2,
              y2: resolved.action.y2,
              color: 'blue',
              label,
              preview: true,
            }
          : {
              name: 'mark',
              shape: 'box',
              x: resolved.action.x,
              y: resolved.action.y,
              width: item?.width ?? 68,
              height: item?.height ?? 36,
              color: 'blue',
              label,
              preview: true,
            }
        if (typeof this.host.previewAnnotation === 'function') {
          this.host.previewAnnotation(markAction)
        } else {
          this.host.preview?.(markAction)
        }
        task.history.push(resolved.action)
        task.pending.shift()
        const prefix = cfg.dryRun ? '预演完成（未执行真实输入）：' : '仅标注模式（未执行真实输入）：已高亮目标 '
        const targetText = drag
          ? resolved.label
          : (item?.number ? '#' + item.number + ' ' : '') + (item?.name || describe(resolved.action))
        const msg = prefix + targetText.trim()
        if (task.pending.length === 1 && task.pending[0].name === 'done') {
          task.pending[0] = { name: 'done', text: msg, controlPreview: true }
        }
      }
      const byName =
        a.name === 'locate' && cfg.desktop && cfg.localAx && (task.resolveTarget || this.host.resolveControlName)
      if (a.name === 'locate' && task.resolveTarget && !byName) throw Error('请开启本地控件读取并结束当前任务')
      if (a.name === 'controlNumber' || byName) {
        task.skipMemory = true
        if (!cfg.desktop || (!byName && !this.host.resolveControlNumber)) {
          throw Error('控件编号仅在桌面模式下可用，请先切换到桌面屏幕。')
        }
        this.update('thinking', byName ? a.label : '#' + a.number)
        signal.throwIfAborted()
        const request = task.resolveTarget
          ? task.resolveTarget(signal)
          : byName
            ? this.host.resolveControlName(a, signal)
            : this.host.resolveControlNumber(a, signal)
        const resolved = await untilAbort(request, signal)
        signal.throwIfAborted()
        if (resolved.status === 'disambiguate') {
          this.update('done', resolved.message, { disambiguate: true, candidates: resolved.items })
          this.controller = this.task = null
          return
        }
        if (
          task.pointing &&
          (resolved.action?.name !== a.gesture ||
            typeof resolved.verify !== 'function' ||
            !resolved.axContext?.active ||
            (a.gesture === 'click' && !isAxClick(resolved.action)))
        )
          throw Error('无障碍目标绑定已失效')
        if (a.gesture !== 'mark') {
          if (cfg.guide || cfg.dryRun) {
            previewControlTarget(resolved, a.gesture)
            continue
          }
          task.axContext = resolved.axContext
          task.localVerify = resolved.verify
          task.localNearProtected = Boolean(resolved.nearProtected)
          task.localControlAction = true
        }
        a = resolved.action
      } else if (a.name === 'locate') {
        if (!cfg.desktop || !cfg.localOcr) throw Error('请在设置中启用本地文字定位或本地控件读取')
        this.update('thinking', a.label)
        signal.throwIfAborted()
        a = action(await this.host.locate(a, signal))
        signal.throwIfAborted()
        if (a.name !== task.pending[0].gesture) throw Error('文字定位结果无效')
      }
      if (a.name === 'movePanel' && !cfg.desktop) throw Error('只能在桌面模式下移动控制条')
      if (cfg.guide && !visibleOnly.has(a.name)) throw Error('仅标注模式下不能操作界面，请改用“圈出”或“指出”')
      if (!task.local && !task.workflow) checkModelStep(task, a, cfg)
      if (
        !task.local &&
        !task.workflow &&
        task.progress &&
        cfg.desktop &&
        task.frame != null &&
        task.rounds > 1 &&
        task.history.length > 0 &&
        a.name !== 'done'
      ) {
        const visibleChanged = actionMadeProgress({
          readback: task.axReadback,
          visualChanged: task.priorEvidence && task.evidence && this.host.hasVisibleProgress
            ? this.host.hasVisibleProgress(task.priorEvidence, task.evidence, task.lastInputAction)
            : task.before != null && task.frame !== task.before,
        })
        const stallVerdict = task.progress.evaluateProposal([a, ...task.pending.slice(1)], {
          focus: task.focus,
          frameHash: task.frame,
          visibleChanged,
          guide: cfg.guide,
          generation: task.progress.generation,
        })
        if (stallVerdict.status === 'suggest' && canRecoverValidation(task, cfg)) {
          throw new StalePlan('validation', {
            data: stallVerdict.feedback,
            fallbackError: Error(stallVerdict.message),
          })
        }
        if (stallVerdict.status === 'pause') {
          this.interrupt('stall')
          this.update('paused', stallVerdict.message, { stall: stallVerdict })
          return
        }
      }
      if (a.name === 'done') return this.#finishTask(task, cfg, a, signal, parent)
      if (Math.max(task.history.length, task.spentSteps ?? 0) >= this.maxSteps)
        throw Error('已达到 ' + this.maxSteps + ' 步上限，请重新下令')
      if (Math.max(task.history.length, task.spentSteps ?? 0) >= task.stepLimit) {
        task.checkpoint = 'steps'
        task.pending = []
        this.interrupt()
        this.update(
          'paused',
          '已完成 ' + Math.max(task.history.length, task.spentSteps ?? 0) + ' 步操作，请确认进度后点「继续执行」',
          { checkpoint: true },
        )
        return
      }
      await this.#executeStep(task, cfg, a, signature, signal, parent)
    }
  }

  async #planWorkflow(task, cfg, signal) {
    const wf = task.workflow
    if (wf.index >= wf.steps.length) {
      task.pending = [{ name: 'done', text: '工作流已完成：' + wf.name }]
    } else {
      if (task.rounds >= this.maxRounds) throw Error('已达到 ' + this.maxRounds + ' 轮上限，请重新下令')
      task.rounds++
      const step = wf.steps[wf.index]
      if (cfg.guide && !visibleOnly.has(step.name)) {
        throw Error('仅标注模式下不能操作界面，请改用“圈出”或“指出”')
      }
      const focus = cfg.desktop && !visibleOnly.has(step.name) ? this.host.focusToken?.() : undefined
      if (cfg.desktop && !visibleOnly.has(step.name)) {
        if (focus == null) throw Error('无法确认目标窗口，已停止工作流重放')
        const currentFocusName = focusName(this.host, focus) || ''
        if (wf.initialFocus === undefined) {
          wf.initialFocus = focus
          wf.initialFocusName = currentFocusName
        } else if (!isSameFocusOwner(wf.initialFocus, wf.initialFocusName, focus, currentFocusName)) {
          throw Error('目标窗口已切换到其他应用，已停止工作流重放')
        }
      }
      this.update('thinking', `${wf.name} · 第 ${wf.index + 1}/${wf.steps.length} 步`, {
        workflowStep: {
          id: wf.id,
          name: wf.name,
          index: wf.index,
          total: wf.steps.length,
          target: step.target || step.name,
        },
      })
      signal.throwIfAborted()
      task.axContext?.invalidate()
      task.axContext = null
      task.evidence = undefined
      const resolver = wf.resolveStep || this.host.resolveWorkflowStep
      if (typeof resolver !== 'function') throw Error('工作流重定位处理器未就绪')
      const selectedCandidate = wf.selectedCandidate
      wf.selectedCandidate = null
      const resolved = await untilAbort(
        resolver(
          step,
          wf.index,
          {
            task,
            config: cfg,
            focus,
            selectedCandidate,
            recordEvidence(value) {
              signal.throwIfAborted()
              task.evidence = value
            },
            recordObservation(observation) {
              signal.throwIfAborted()
              task.axContext?.invalidate()
              const ctx = createAxContext(observation)
              task.axContext = ctx
              if (!task.axLabels) task.axLabels = new Set()
              for (const label of ctx.exposedLabels()) task.axLabels.add(label)
              return ctx
            },
          },
          signal,
        ),
        signal,
      )
      signal.throwIfAborted()
      if (focus !== undefined && focusChanged(this.host, focus)) {
        throw Error('目标窗口已切换，已停止工作流重放')
      }
      if (!resolved || resolved.status === 'blocked') {
        throw Error(resolved?.message || '检测到受保护或敏感目标，已阻止工作流重放')
      }
      if (resolved.status === 'pause') {
        const candidates = Array.isArray(resolved.candidates) ? resolved.candidates : null
        if (['ambiguous_target', 'confirm_scroll_target'].includes(resolved.reason) && candidates?.length) {
          wf.disambiguation = {
            workflowId: wf.id,
            workflowName: wf.name,
            stepIndex: wf.index,
            target: step.target || '',
            candidates,
          }
        }
        this.interrupt('workflow-pause')
        this.update('paused', resolved.message || '工作流已暂停，请确认后继续', {
          workflowPause: {
            reason: resolved.reason || 'paused',
            workflowId: wf.id,
            workflowName: wf.name,
            stepIndex: wf.index,
            totalSteps: wf.steps.length,
            target: step.target || step.name,
            ...(candidates ? { candidates } : {}),
          },
        })
        return
      }
      if (resolved.status !== 'ready' || !resolved.action) {
        throw Error(resolved.message || '工作流步骤解析失败')
      }
      const built = action(resolved.action)
      if (cfg.guide && !visibleOnly.has(built.name)) {
        throw Error('仅标注模式下不能操作界面，请改用“圈出”或“指出”')
      }
      task.focus = focus
      wf.currentStep = step
      wf.currentControlLabel = resolved.controlLabel || ''
      wf.currentMode = resolved.mode || 'local'
      wf.stepMeta = resolved.meta || null
      task.activity.route = wf.currentMode === 'vision' ? 'vision' : 'local'
      task.pending = [built]
    }
  }

  #planNext(task, cfg, previous, signal) {
    if (Math.max(task.rounds, task.spentRounds ?? 0) >= this.maxRounds)
      throw Error('已达到 ' + this.maxRounds + ' 轮上限，请重新下令')
    if (Math.max(task.rounds, task.spentRounds ?? 0) >= task.roundLimit) {
      task.checkpoint = 'rounds'
      task.pending = []
      this.interrupt()
      this.update(
        'paused',
        '已完成 ' + Math.max(task.rounds, task.spentRounds ?? 0) + ' 轮操作，请确认进度后点「继续执行」',
        { checkpoint: true },
      )
      return
    }
    task.rounds++
    task.spentRounds = (task.spentRounds ?? 0) + 1
    const focus = task.approvedFocus != null ? this.host.focusToken?.() : undefined
    if (task.approvedFocus !== focus) task.approvedFocus = undefined
    task.activity.route = 'local'
    const quick =
      task.rounds === 1 && !task.flow && !task.revisions
        ? quickPlan(task.goal, cfg, previous, performance.now(), this.host.knownApps?.())
        : null
    task.local = cfg.mode === 'local' || !!quick
    this.update('thinking', '正在观察与规划…')
    signal.throwIfAborted()
    if (!task.local) task.activity.route = cfg.mode
    if (!task.local) task.turn = new PlanningTurn(signal, this.host.timing)
    if (task.local) return quick ?? planLocal(task.goal, { voice: task.voice })
    return modelPlan(this.host, task, cfg, this.memory, task.turn.signal, {
      focus,
      inputHeld: () => this.voiceHold?.task === task,
      clearApproval: () => this.#setApprovedFocus(),
    })
  }

  #acceptPlan(task, cfg, next) {
    let signature
    task.settledRounds = (task.settledRounds ?? 0) + 1
    task.pending = next
    if (!task.pending.length) throw Error('没有可执行的动作')
    if (!task.local && !task.workflow && task.progress && cfg.desktop && task.frame != null) {
      const visibleChanged = actionMadeProgress({
        readback: task.axReadback,
        visualChanged: task.priorEvidence && task.evidence && this.host.hasVisibleProgress
          ? this.host.hasVisibleProgress(task.priorEvidence, task.evidence, task.lastInputAction)
          : task.before != null && task.frame !== task.before,
      })
      const obsVerdict = task.progress.recordObservation({
        round: task.rounds,
        focus: task.focus,
        frameHash: task.frame,
        visibleChanged,
        generation: task.progress.generation,
      })
      if (obsVerdict?.status === 'verified' && obsVerdict.skipAction) {
        task.recoveredVerified = true
      } else if (obsVerdict?.status === 'pause') {
        this.interrupt('stall')
        this.update('paused', obsVerdict.message, { stall: obsVerdict })
        return
      }
    }
    if (!task.local) signature = batchSignature(task, cfg)
    if (
      cfg.guide &&
      task.pending.some((item) => {
        if (item.name === 'controlNumbers' || item.name === 'controlNumber') return false
        if (item.name === 'locate' && cfg.localAx) return false
        return !visibleOnly.has(item.name === 'locate' ? item.gesture : item.name)
      })
    ) {
      throw Error('仅标注模式下不能操作界面，请改用“圈出”或“指出”')
    }
    return signature
  }

  async #finishTask(task, cfg, a, signal, parent) {
    await task.turn?.check(a)
    signal.throwIfAborted()
    task.axContext?.invalidate()
    task.axContext = null
    task.turn?.abort()
    if (!cfg.dryRun && task.local && !task.external && task.history.length === 1 && task.history[0].name === 'scroll') {
      const first = task.history[0]
      const horizontal = Boolean(first.dx && !first.dy)
      this.scroll = {
        axis: horizontal ? 'x' : 'y',
        direction: Math.sign(horizontal ? first.dx : first.dy),
        time: performance.now(),
      }
    }
    const cleanDone = scrubAxText(a.text, task)
    const goalVerified = Boolean(task.turn && task.verifiedTurn === task.turn)
    const plain = isPlainReceiptText(cleanDone)
    const literalAnswer =
      plain && a[modelText] && !goalVerified && !task.history.length && !task.revisions && asksForLabel(task.goal)
    const ambiguousReceipt =
      cfg.desktop &&
      !cfg.guide &&
      !cfg.dryRun &&
      !task.local &&
      !task.workflow &&
      !task.history.length &&
      !goalVerified &&
      plain &&
      !literalAnswer
    const result = ambiguousReceipt ? '未执行操作，结果未核实' : cleanDone
    if (!cfg.dryRun) this.remember(task, result)
    let canSaveWorkflow = false
    const longSummary = Boolean(literalAnswer || (!ambiguousReceipt && isMultiSentenceSummary(cleanDone)))
    if (!task.workflow && task.recordedSteps?.length) {
      const focusNow = cfg.desktop && !cfg.guide ? this.host.focusToken?.() : undefined
      const appName = focusNow != null ? focusName(this.host, focusNow) : ''
      this.lastCompletedTask = {
        desktop: Boolean(cfg.desktop),
        scope: cfg.desktop ? 'desktop' : 'any',
        appHint: appName || '',
        steps: task.recordedSteps.slice(),
      }
      canSaveWorkflow = !longSummary && hasSubstantiveWorkflowSteps(task.recordedSteps)
    }
    task.approvedFocus = undefined
    if (cfg.dryRun) {
      const previewed = task.history.filter((step) => !visibleOnly.has(step.name)).map(describe)
      const message =
        previewed.length && !a.controlPreview
          ? '预演完成（未执行真实输入）：' + previewed.join(' → ')
          : plain && !literalAnswer
            ? '预演完成（未执行真实输入）'
            : cleanDone
      this.update('done', message, {
        dryRun: true,
        executed: false,
        previewed,
        ...(literalAnswer ? { answer: cleanDone } : {}),
        ...(a[modelText] && message === cleanDone ? { fromModel: true } : {}),
      })
    } else {
      const suggest =
        canSaveWorkflow &&
        goalVerified &&
        !task.revisions &&
        !task.flow &&
        !task.external &&
        !cfg.guide &&
        (!cfg.desktop || (task.recordingApp && task.recordingApp === this.lastCompletedTask.appHint)) &&
        suggestWorkflow(this.workflowPatterns, this.lastCompletedTask)
      this.update('done', result, {
        ...(goalVerified ? { verified: true } : {}),
        ...(ambiguousReceipt ? { unverified: true } : {}),
        ...(literalAnswer ? { answer: cleanDone } : {}),
        ...(a[modelText] && !ambiguousReceipt ? { fromModel: true } : {}),
        ...(canSaveWorkflow ? { canSaveWorkflow: true } : {}),
        ...(suggest ? { suggestWorkflow: true } : {}),
      })
    }
    parent.throwIfAborted()
    this.controller = this.task = null
  }

  async #executeStep(task, cfg, a, signature, signal, parent) {
    const focus =
      cfg.desktop && !visibleOnly.has(a.name) ? (task.local ? this.host.focusToken?.() : task.focus) : undefined
    const startFocusEpoch = task.focusEpoch ?? 0
    if (focus !== undefined) task.lastObservedFocus = focus
    let reuseApproval = false
    const assertFocus = (handoff) => {
      if (task.flow?.hold) throw Error('指令未确认，已暂停操作')
      const desktopTransition =
        task.focusEpoch === startFocusEpoch + 1 ||
        (task.focusEpoch === startFocusEpoch + 2 && task.emptyForegroundEpoch === startFocusEpoch + 1)
      const desktopFocus = handoff?.id
      const knownStart = focus != null || (focus === null && handoff?.panelOnly && task.focusEpoch === startFocusEpoch + 1)
      if (
        desktopFocus &&
        knownStart &&
        desktopFocus !== focus &&
        a.name === 'doubleClick' &&
        !reuseApproval &&
        !task.external &&
        !task.workflow &&
        !task.pending.some(isInput) &&
        desktopTransition &&
        task.lastObservedFocus === desktopFocus &&
        this.host.focusToken?.() === desktopFocus
      )
        return
      if (
        focusChanged(this.host, focus) ||
        (focus !== undefined && (task.focusEpoch ?? 0) !== startFocusEpoch) ||
        (reuseApproval && task.approvedFocus !== focus)
      )
        throw Error('无法确认目标窗口，已取消输入')
    }
    const crossCheck = cfg.brain === 'dual' && !task.local && !task.workflow && clicks.has(a.name)
    if (crossCheck && !task.reviewer) throw Error('视觉核验未完成，已取消点击')
    const checked =
      (cfg.fastDecision || task.turn?.streaming) && crossCheck
        ? Promise.resolve(task.reviewer(a, signal)).then(
            () => null,
            (error) => error,
          )
        : null
    const verifyTarget = async () => {
      if (!checked) return task.reviewer(a, signal)
      const error = await checked
      if (error) throw error
    }
    const explicitPolicy = isValidAskPolicy(cfg.askPolicy) ? cfg.askPolicy : null
    const groupReview =
      !explicitPolicy && cfg.taskReview && cfg.desktop && !task.local && !task.voice && !task.flow
    const groupKeyboard = groupReview && focus != null
    const hitsProtected = (act) => {
      const axArea = task.axContext?.scope?.area
      if (!cfg.desktop || axArea == null) return false
      if (act.name === 'drag' && act.x != null && act.x2 != null) {
        return task.axContext.hitsProtectedDrag(toPoint(act, axArea), toPoint({ x: act.x2, y: act.y2 }, axArea))
      }
      return !isAxClick(act) && clicks.has(act.name) && act.x != null && task.axContext.hitsProtected(toPoint(act, axArea))
    }
    const draft = explicitPolicy === 'turbo' && a.messageReview ? justTypedDraft(task.history, true) : ''
    const sendContext = {
      draft,
      voiceSend: Boolean(
        task.voiceSendEligible &&
          draft &&
          task.history.findLast(isInput)?.[actionFocus] === focus &&
          justTypedDraft(task.history) === draft &&
          matchesVoiceSendRequest(task.goal, a.messageReview),
      ),
      previousSend: task.previousSend,
      sensitiveDraft: task.sensitiveDraft,
      multilineDraft: task.multilineDraft,
      local: task.local,
      external: task.external,
      voice: Boolean(task.voice),
      live: false,
      flow: Boolean(task.flow || task.workflow),
      workflow: Boolean(task.workflow),
      focus,
    }
    const axClick = isAxClick(a)
    let resolvedAx = null
    if (axClick) {
      const resolved = resolveAxBinding(a, task.axContext)
      if (!resolved || !task.axContext.lock(resolved.id)) throw new StalePlan('ax')
      const entry = task.axContext.lookup(resolved.id)
      resolvedAx = { ...resolved, candidate: entry?.candidate ?? null }
    }
    const needsSingleLabel =
      !cfg.fastDecision &&
      (!cfg.axTree || task.workflow?.currentMode === 'vision') &&
      cfg.desktop &&
      !task.local &&
      (!task.workflow || task.workflow.currentMode === 'vision') &&
      !axClick &&
      clicks.has(a.name) &&
      a.x != null &&
      !a[ocrTarget] &&
      !a[observedLabel] &&
      (explicitPolicy === 'smart' || explicitPolicy === 'turbo' || cfg.autoOrdinary || cfg.turbo) &&
      typeof this.host.observeLabel === 'function'
    if (needsSingleLabel) {
      let label
      try {
        label = await untilAbort(this.host.observeLabel(a, task, signal), signal)
      } catch {
        signal.throwIfAborted()
      }
      signal.throwIfAborted()
      if (typeof label === 'string' && label.trim()) a[observedLabel] = label.trim()
    }
    const protectedHit = hitsProtected(a)
    const sameApprovedFocus = task.approvedFocus === focus && focus != null
    const isOrdinaryLegacyClick = (act) =>
      !isAxClick(act) &&
      !hitsProtected(act) &&
      cfg.desktop &&
      !explicitPolicy &&
      cfg.fastClicks &&
      act.name === 'click' &&
      !act.review &&
      !act.messageReview &&
      !act[ocrTarget] &&
      !task.voice &&
      !task.flow
    if (
      task.turn?.streaming &&
      groupKeyboard &&
      !sameApprovedFocus &&
      !explicitPolicy &&
      !cfg.autoOrdinary &&
      !cfg.turbo &&
      cfg.brain === 'single' &&
      !crossCheck &&
      isOrdinaryLegacyClick(a)
    ) {
      const suffix = await task.turn.finish()
      signal.throwIfAborted()
      if (suffix) {
        task.pending = modelBatch(suffix, task.adaptive && !cfg.guide, task.before, task.frame, task.unchangedTurn)
        signature = batchSignature(task, cfg)
        a = task.pending[0]
      }
    }
    const needsBatchKeyboardConsent =
      groupKeyboard && !sameApprovedFocus && task.pending.some((p) => p !== a && canShareTaskApproval(p))
    const hasAxContext = Boolean(task.axContext?.active && !task.axContext.consumed)
    const sensitiveFocused = Boolean(hasAxContext && task.axContext.sensitiveFocused)
    const axControls = task.axContext?.promptControls?.()
    const focusedControls = axControls?.filter((c) => c.focused === true) ?? []
    const axFocusedControl = focusedControls.length === 1 ? focusedControls[0] : null
    const activeFocusName = focus != null ? focusName(this.host, focus) : undefined
    const approvalContext = {
      ...sendContext,
      focusName: activeFocusName,
      axClick,
      hasAxContext,
      sensitiveFocused,
      axBinding: resolvedAx?.binding ?? null,
      axCandidate: resolvedAx?.candidate ?? null,
      axFocusedControl,
      observedLabel: a[observedLabel],
      ocrTarget: a[ocrTarget],
      controlLabel:
        task.workflow && task.workflow.currentMode !== 'vision' ? task.workflow.currentControlLabel || undefined : undefined,
      riskTargetHint: task.workflow?.currentStep?.target || undefined,
      protectedHit,
      nearProtected: Boolean(task.localNearProtected),
      verifiedTarget: task.verifiedTarget,
      sameApprovedFocus,
      groupReview,
      groupKeyboard,
      canShareTaskApproval: canShareTaskApproval(a),
      needsBatchKeyboardConsent,
      risk: null,
      lowRiskClick: Boolean(a[lowRiskClick]),
      crossCheck,
    }
    const decision = evaluateApproval(a, cfg, approvalContext)
    const review = !!task.checkClick || !!task.resolveTarget || decision.requiresReview
    const strictWatch = Boolean(decision.safetyFloor)
    if (task.turn) task.turn.strictWatch = strictWatch
    const startApproval = decision.allowGrouped
    reuseApproval = decision.reuseApproval
    if (decision.safetyFloor || (!decision.reuseApproval && !decision.autoAllowed) || !sameApprovedFocus) {
      this.#setApprovedFocus()
    }
    const recheckTarget =
      (axClick && (!task.workflow || (task.evidence != null && typeof this.host.recheck === 'function'))) ||
      (task.evidence &&
        clicks.has(a.name) &&
        this.host.recheck &&
        (review || decision.policy === 'smart' || decision.policy === 'turbo'))
    if (task.turn && a.name !== 'wait' && a.name !== 'movePanel') {
      await task.turn.check(a)
      signal.throwIfAborted()
      task.turn.preview = !!(review && a.x != null && this.host.preview)
      if (visibleOnly.has(a.name)) task.turn.target = undefined
    }
    let inputReview
    if (review) {
      if (task.flow?.hold) await task.flow.wait(signal, true)
      assertFocus()
      this.host.preview?.(a)
      signal.throwIfAborted()
      const start = performance.now()
      const approval = this.ask(a, signal, {
        grouped: startApproval,
        required:
          !!task.checkClick ||
          !!task.resolveTarget ||
          Boolean(decision.safetyFloor) ||
          !decision.allowCountdown ||
          groupReview ||
          explicitPolicy != null ||
          cfg.autoOrdinary ||
          cfg.turbo ||
          axClick ||
          protectedHit ||
          !!a.messageReview,
        countdownAllowed: decision.allowCountdown,
        reviewReason: decision.reviewReason,
        messageReview: a.messageReview,
      }).then((answer) => {
        inputReview = answer
        signal.throwIfAborted()
        this.host.timing?.('approval', start)
        if (crossCheck) this.update('thinking', '正在核对点击位置…', { checkingTarget: true })
      })
      if (crossCheck) await untilAbort(Promise.all([approval, verifyTarget()]), signal)
      else await approval
    } else if (crossCheck) await untilAbort(verifyTarget(), signal)
    signal.throwIfAborted()
    if (review || crossCheck) task.reviewer = null
    if (
      task.turn &&
      (!visibleOnly.has(a.name) || a.name === 'movePanel' || (a.name === 'wait' && task.turn.streaming))
    ) {
      const suffix = await task.turn.finish()
      signal.throwIfAborted()
      if (suffix) {
        task.pending = modelBatch(suffix, task.adaptive && !cfg.guide, task.before, task.frame, task.unchangedTurn)
        signature = batchSignature(task, cfg)
      }
      if (axClick && !resolveAxBinding(a, task.axContext)) throw new StalePlan('ax')
      if (a.name === 'movePanel') {
        task.turn.stopWatching()
      } else if (a.name !== 'wait') {
        if (recheckTarget) {
          // Electron can reuse a pending screen read even after its caller aborts.
          // Let the poll finish under its existing timeout before host.recheck.
          await task.turn.watcher?.waitForSample?.()
          signal.throwIfAborted()
        } else if (task.turn.watcher && (review || suffix || crossCheck)) {
          if (task.turn.preview) {
            this.host.clearPreview?.()
            await delay(40, signal)
            task.turn.preview = false
          }
          await task.turn.check(a)
          signal.throwIfAborted()
        }
        task.turn.stopWatching()
      }
    }
    const guardVoice = !visibleOnly.has(a.name)
    let announced = false
    for (;;) {
      if (guardVoice && this.voiceHold?.task === task) await this.waitForVoiceInput(task, signal)
      if (task.flow?.hold) await task.flow.wait(signal, true)
      signal.throwIfAborted()
      const epoch = task.voiceEpoch
      if (task.turn?.verifyBatch && isInput(a)) {
        const checkedBatch = await untilAbort(task.turn.verifyBatch(a), signal)
        signal.throwIfAborted()
        if (!checkedBatch?.ok) throw new StalePlan(checkedBatch?.reason || 'capture')
      }
      if ((axClick || a.name === 'drag') && task.local && typeof task.localVerify === 'function') {
        assertFocus()
        this.host.clearPreview?.()
        await untilAbort(task.localVerify(a, signal), signal)
        signal.throwIfAborted()
      } else if (recheckTarget) {
        if (axClick && (task.evidence == null || typeof this.host.recheck !== 'function')) {
          throw Error('缺少目标复检证据，已取消点击')
        }
        assertFocus()
        if (axClick) this.host.clearPreview?.()
        // A per-step approval of an ordinary click can target the blank
        // interior of an input. Still recheck its pixels and focus after approval.
        const ordinaryPerStep = explicitPolicy === 'always' && !crossCheck && !task.local && !task.external &&
          !task.workflow && !task.checkClick && !task.resolveTarget
        await untilAbort(
          this.host.recheck(task.evidence, a, signal, cfg.speed === 'fast' && !cfg.localOcr, {
            strict: strictWatch || (review && !ordinaryPerStep),
            tolerateDynamicTarget: Boolean(task.dynamicTarget && !review && !strictWatch),
            ...(axClick && !strictWatch && task.workflow?.stepMeta?.allowUniformTarget ? { allowUniformTarget: true } : {}),
          }),
          signal,
        )
        signal.throwIfAborted()
      }
      if (task.workflow?.stepMeta?.recheckFocus) {
        await untilAbort(task.workflow.stepMeta.recheckFocus(), signal)
        signal.throwIfAborted()
      }
      if (!announced) this.update('running', describe(a), { kind: a.name })
      announced = true
      signal.throwIfAborted()
      if (task.flow?.hold) continue
      if (!guardVoice || (epoch === task.voiceEpoch && this.voiceHold?.task !== task)) break
    }
    assertFocus()
    if (inputReview?.verifyInput && a.name === 'type') {
      task.inputRecoveryAuth = {
        granted: true,
        taskId: String((task.recoveryTaskId ??= ++this.seq)),
        approvalId: inputReview.approvalId,
      }
      const captureEpoch = task.voiceEpoch
      const capture = this.host.captureInputRecovery({
        action: a,
        focus,
        authorization: task.inputRecoveryAuth,
        signal,
      })
      await untilAbort(
        Promise.resolve(capture).then((result) => {
          if (result?.status !== 'captured') {
            if (!signal.aborted) task.inputRecoveryAuth = null
          } else if (signal.aborted || this.task !== task) {
            this.host.releaseInputRecovery?.(result.token)
          } else {
            task.inputRecoveryToken = result.token
          }
        }),
        signal,
      )
      signal.throwIfAborted()
      if (captureEpoch !== task.voiceEpoch || this.voiceHold?.task === task)
        return this.takeOver('指令已变化，请检查后继续')
      assertFocus()
    }
    if (axClick && !resolveAxBinding(a, task.axContext)) throw new StalePlan('ax')
    if (startApproval && review) {
      this.#setApprovedFocus(focus)
      signal.throwIfAborted()
    }
    if (signature !== undefined) {
      task.repeatedBatch = task.previousBatch === signature
      task.previousBatch = signature
    }
    await this.#dispatchApproved(task, cfg, a, signal, parent, {
      focus,
      assertFocus,
      guardVoice,
      inputReview,
      axClick,
      resolvedAx,
      protectedHit,
      approvalContext,
      explicitPolicy,
    })
  }

  async #dispatchApproved(
    task,
    cfg,
    a,
    signal,
    parent,
    { focus, assertFocus, guardVoice, inputReview, axClick, resolvedAx, protectedHit, approvalContext, explicitPolicy },
  ) {
    task.recoveredVerified = false
    task.inputInFlight = !cfg.dryRun && isInput(a) ? a.name : null
    if (task.inputInFlight) {
      task.dispatchedAction = a
      task.dispatchedSettled = false
      task.dispatchedFocus = focus
    }
    const inputProgress =
      task.inputInFlight === 'type'
        ? { dispatched: 0, total: Array.from(a.text).length, uncertain: false, complete: false }
        : null
    task.inputProgress = inputProgress
    let progressOpen = true
    const reportInputProgress = inputProgress
      ? (update) => {
          if (!progressOpen || this.task !== task || task.inputProgress !== inputProgress) return
          if (
            Number.isInteger(update.dispatched) &&
            update.dispatched >= inputProgress.dispatched &&
            update.dispatched <= inputProgress.total
          ) {
            inputProgress.dispatched = update.dispatched
          }
          if (update.uncertain) inputProgress.uncertain = true
          if (update.complete && inputProgress.dispatched === inputProgress.total) inputProgress.complete = true
        }
      : undefined
    task.pending.shift()
    const dispatchEpoch = task.voiceEpoch
    const dispatch = guardVoice ? { controller: new AbortController() } : null
    const beforePress = task.checkClick
      ? () => task.checkClick(signal)
      : a.name === 'scroll' && task.workflow?.stepMeta?.recheckFocus
        ? () => task.workflow.stepMeta.recheckFocus()
        : undefined
    let verifyAx
    if (axClick) {
      const resolved = resolveAxBinding(a, task.axContext)
      if (!resolved) throw Error('无障碍目标绑定已失效')
      const { ctx, binding } = resolved
      const assertBinding = () => {
        if (this.task !== task || task.axContext !== ctx || !resolveAxBinding(a, ctx)) {
          throw Error('无障碍目标绑定已失效')
        }
      }
      const runHitTest = typeof this.host.hitTest === 'function' ? this.host.hitTest.bind(this.host) : null
      verifyAx = {
        binding,
        scope: ctx.scope,
        assertBinding,
        ...(runHitTest
          ? {
              hitTest(req, sig) {
                assertBinding()
                return runHitTest({ binding, ...req }, sig)
              },
            }
          : {}),
      }
    } else if (
      cfg.desktop &&
      (clicks.has(a.name) || a.name === 'drag') &&
      !protectedHit &&
      task.axContext?.protectedRects?.length > 0
    ) {
      const ctx = task.axContext
      verifyAx = {
        checkProtected: (pt) => ctx.hitsProtected(pt),
        checkProtectedDrag: (start, end) => ctx.hitsProtectedDrag(start, end),
      }
    }
    if (a.name === 'drag' && task.pointing) {
      if (protectedHit || !task.axContext?.active || typeof task.localVerify !== 'function')
        throw Error('无障碍目标绑定已失效')
      verifyAx = { ...verifyAx, verifyDrag: task.localVerify }
    }
    const stepRecord = task.activity.dispatch(a.name)
    const dispatchEntry =
      !cfg.dryRun && isInput(a) && task.progress
        ? task.progress.markDispatched(a, {
            focus,
            frameHash: task.frame,
            generation: task.progress.generation,
          })
        : null
    if (a.name === 'wait') {
      if (typeof this.host.wait === 'function') {
        const res = await this.host.wait(a, cfg, signal, task)
        task.waitWakeup = res && res.woke ? { reason: res.reason, elapsedMs: res.elapsedMs } : null
      } else {
        await delay(a.ms, signal)
        task.waitWakeup = null
      }
    } else if (cfg.dryRun && typeof this.host.perform !== 'function' && !visibleOnly.has(a.name)) {
      if (a.x != null && a.y != null) {
        this.host.previewAnnotation?.({
          name: 'mark',
          shape: 'box',
          x: a.x,
          y: a.y,
          width: 68,
          height: 36,
          color: 'blue',
          label: '预演：' + describe(a),
          preview: true,
        })
      }
      if (axClick) {
        task.axContext?.consume(a[axTarget].id)
        task.axContext = null
      }
    } else {
      task.dispatch = dispatch
      try {
        await this.host.perform(
          a,
          cfg,
          dispatch ? AbortSignal.any([signal, dispatch.controller.signal]) : signal,
          (position, desktopFocus) => {
            if (guardVoice && (dispatchEpoch !== task.voiceEpoch || this.voiceHold?.task === task))
              throw Error('指令未确认，已暂停操作')
            if (axClick) verifyAx.assertBinding()
            if (verifyAx?.verifyDrag && !task.axContext?.active) throw Error('无障碍目标绑定已失效')
            assertFocus(inputReview ? desktopFocus : undefined)
            task.assertTarget?.(position)
          },
          beforePress,
          verifyAx,
          reportInputProgress,
        )
        if (dispatchEntry) task.progress?.confirmDispatched?.(dispatchEntry, { verified: true })
      } catch (error) {
        if (dispatchEntry && (error?.dispatched || error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT')) {
          const pause = task.progress?.markDispatchedTimeout?.(dispatchEntry, { reason: 'timeout' })
          if (pause?.status === 'pause') return this.takeOver(pause.message)
        }
        if (!dispatch?.controller.signal.aborted || parent.aborted) throw error
        if (this.voiceHold?.task !== task && !inputProgress?.dispatched && !inputProgress?.uncertain) throw error
      } finally {
        if (task.dispatchedAction === a) task.dispatchedSettled = true
        if (task.interruptedInput?.action === a) {
          task.interruptedInput.settled = true
          task.interruptedInput.progress = inputProgress ? { ...inputProgress } : null
        }
        if (task.dispatch === dispatch) task.dispatch = null
        progressOpen = false
        if (axClick) {
          task.axContext?.consume(a[axTarget].id)
          task.axContext = null
        }
        if (task.localControlAction) {
          this.host.onControlNumberActionComplete?.()
          task.localVerify = null
          task.localNearProtected = false
          task.localControlAction = false
        }
      }
      if (dispatch?.controller.signal.aborted) {
        while (this.voiceHold?.task === task) await this.waitForVoiceInput(task, parent)
        parent.throwIfAborted()
        return this.takeOver('输入已中断，请确认后重新下令')
      }
    }
    return this.#settleStep(task, cfg, a, signal, stepRecord, {
      focus,
      axClick,
      resolvedAx,
      approvalContext,
      explicitPolicy,
    })
  }

  async #settleStep(task, cfg, a, signal, stepRecord, { focus, axClick, resolvedAx, approvalContext, explicitPolicy }) {
    signal.throwIfAborted()
    if (typeof task.activity.settleStep === 'function') {
      task.activity.settleStep(stepRecord, cfg.dryRun ? 'previewed' : 'executed')
    } else {
      stepRecord.outcome = cfg.dryRun ? 'previewed' : 'executed'
    }
    if (!cfg.dryRun && isInput(a)) {
      this.host.onActionDispatched?.({
        taskId: task.activity,
        taskVersion: task.revisions?.length ?? 0,
        action: a,
        dispatched: true,
      })
    }
    if (a.name === 'scroll' && !cfg.dryRun) {
      this.host.invalidateControlNumbers?.('scroll')
    }
    if (!task.local && task.inputInFlight) {
      task.lastInputAction = a
      if (task.sharedFrame) {
        task.actionEvidence ??= createActionEvidence()
        task.actionEvidence.dispatched(a, task.sharedFrame)
      }
      task.waitWakeup = null
      task.priorEvidence = task.evidence
      task.before = task.frame
      task.unchangedConsecutive = task.unchangedTurn ? (task.unchangedConsecutive ?? 0) + 1 : 0
      task.inputAt = performance.now()
      if (focusChanged(this.host, focus)) {
        this.#setApprovedFocus()
        task.verifiedTarget = null
        if (a.name === 'click' && task.pending.some(isInput)) task.pending = []
      } else if (a.name === 'click' && focus != null) {
        if (axClick && resolvedAx) {
          const label = String(resolvedAx.binding?.name || resolvedAx.candidate?.name || '').trim()
          const role = String(resolvedAx.binding?.role || resolvedAx.candidate?.role || '').trim()
          const subrole = String(resolvedAx.binding?.subrole || '').trim()
          task.verifiedTarget =
            !isSensitiveRole(role, subrole) && !isSensitiveLabel(label)
              ? { focus, role, subrole, label, editable: isEditableRole(role) || isEditableLabel(label) }
              : null
        } else if (a[observedLabel] || a[ocrTarget]) {
          const label = String(a[observedLabel] || a[ocrTarget] || '').trim()
          task.verifiedTarget =
            label && !isSensitiveLabel(label)
              ? { focus, role: '', subrole: '', label, editable: isEditableLabel(label) }
              : null
        } else {
          task.verifiedTarget = null
        }
      } else if (a.name === 'key' && focusShiftKeys.has(a.key)) {
        task.verifiedTarget = null
      }
    }
    task.validationFeedback = null
    task.dynamicTarget = false
    if (focus != null) Object.defineProperty(a, actionFocus, { value: focus, enumerable: false, configurable: true })
    task.history.push(a)
    task.spentSteps = (task.spentSteps ?? 0) + 1
    if (task.workflow) {
      const wf = task.workflow
      const verifier = wf.verifyStep || this.host.verifyWorkflowStep
      const currentStep = wf.currentStep
      const stepMeta = wf.stepMeta
      if (!cfg.dryRun && typeof verifier === 'function' && currentStep) {
        const check = await untilAbort(
          verifier(currentStep, a, wf.index, { task, config: cfg, focus, meta: stepMeta }, signal),
          signal,
        )
        signal.throwIfAborted()
        if (!check?.ok) throw Error(check?.message || '未能确认步骤预期效果，已停止工作流重放')
        if (currentStep.expectedEffect && isInput(a)) {
          if (typeof task.activity.settleStep === 'function') task.activity.settleStep(stepRecord, 'verified')
          else stepRecord.outcome = 'verified'
        }
      }
      wf.index++
      wf.currentStep = null
      wf.currentControlLabel = ''
      wf.stepMeta = null
    } else if (!cfg.dryRun && !task.external) {
      task.recordedSteps ??= []
      if (cfg.desktop) {
        const app = approvalContext.focusName
        if (task.recordingApp === undefined) task.recordingApp = app || null
        else if (task.recordingApp !== app) task.recordingApp = null
      }
      task.recordedSteps.push(buildRecordedStep(a, approvalContext, cfg))
    }
    task.inputInFlight = null
    task.inputProgress = null
    if (task.inputRecoveryToken != null) this.host.releaseInputRecovery?.(task.inputRecoveryToken)
    task.inputRecoveryToken = null
    task.inputRecoveryAuth = null
    task.dispatchedAction = null
    task.dispatchedFocus = null
    if (explicitPolicy === 'turbo') {
      if (a.name === 'type') {
        task.previousSend = false
        const currentDraft = justTypedDraft(task.history, true)
        task.sensitiveDraft ||= isSensitiveDraftText(a.text) || isSensitiveDraftText(currentDraft)
        task.multilineDraft = hasMultilineText(currentDraft)
      } else if (a.name === 'key' && a.key === 'shift+enter') {
        task.multilineDraft = true
      } else if (isSendAction(a, approvalContext)) {
        task.voiceSendEligible = false
        task.previousSend = true
        task.sensitiveDraft = false
        task.multilineDraft = false
      }
    }
    if (
      a.name !== 'wait' &&
      a.name !== 'movePanel' &&
      ((!task.local && !task.pending.length && !(task.adaptive && isInput(a))) || task.pending[0]?.name === 'locate')
    ) {
      const simple = ['move', 'type', 'mark', 'clear'].includes(a.name)
      const fastClick = !task.local && a.name === 'click' && task.frame != null
      const settleMs = simple ? 72 : fastClick ? 80 : 160
      await delay(cfg.speed === 'fast' ? settleMs : 160, signal)
    }
  }
}

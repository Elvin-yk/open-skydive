export function createNativeApproval({ getControl, getConfig, captureBlocked, getWindow, dialog }) {
  function authorized(owner) {
    const config = getConfig()
    return (
      owner &&
      owner === getControl() &&
      !owner.closed &&
      !owner.abortController.signal.aborted &&
      config.desktop &&
      !config.guide &&
      !config.dryRun &&
      !captureBlocked?.()
    )
  }

  async function confirm(data, cancellation) {
    const owner = getControl()
    const assertAuthorized = () => {
      if (!authorized(owner)) throw Error('需要有效的真实桌面控制授权')
      owner.assertUnlocked()
      owner.assertDisplay()
    }
    assertAuthorized()
    const detail = JSON.stringify(data, null, 2)
    if (!detail || detail.length > 4096) throw Error('无法完整预览原生操作')
    const signal = cancellation
      ? AbortSignal.any([owner.abortController.signal, cancellation])
      : owner.abortController.signal
    const prompt = new AbortController()
    const close = () => prompt.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', close, { once: true })
    try {
      const { response } = await dialog.showMessageBox(getWindow(), {
        signal: prompt.signal,
        buttons: ['取消', '允许一次'],
        defaultId: 0,
        cancelId: 0,
        message: '允许这次原生桌面操作？请核对操作、应用和文件。',
        detail,
      })
      if (response !== 1 || signal.aborted) throw Error('已取消原生操作')
    } finally {
      signal.removeEventListener('abort', close)
    }
    assertAuthorized()
    return owner
  }

  return { confirm }
}

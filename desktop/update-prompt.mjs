// The main window owns the sheet. Never steal focus from another application.
const messages = {
  en: {
    offline: 'Select the package. Keep latest.json from the same official release in this folder.',
    title: 'Valen Skydive v', update: 'Update and restart', later: 'Later', view: 'View release', skip: 'Skip this version',
    install: 'Download and verify the update, then restart Valen Skydive. Save your work first.',
    authorize: 'Save your work. Your system will ask for administrator authorization to install the verified update before restarting Valen Skydive.',
    manual: 'This installation requires a manual update. Open the release page to download it.',
    deferred: 'Valen Skydive is busy. Finish updating from Settings when you’re ready.',
    failed: 'Update failed. Check for updates again in Settings.',
  },
  zh: {
    offline: '请选择更新包。请将同一官方版本的 latest.json 与更新包放在同一文件夹。',
    title: '发现新版本 Valen Skydive v', update: '更新并重启', later: '稍后', view: '查看新版本', skip: '不再提醒此版本',
    install: '请先保存当前工作。下载并校验完成后，Valen Skydive 将自动重启。',
    authorize: '请先保存工作。下载并校验完成后，系统会请求管理员授权。安装成功后将重启 Valen Skydive。',
    manual: '当前安装方式需要手动更新。可前往发布页下载安装包。',
    deferred: '应用正在使用中。请稍后在设置中完成更新。',
    failed: '更新失败，请在设置中重新检查更新。',
  },
  pt: {
    offline: 'Selecione o pacote. Mantenha o latest.json da mesma versão oficial nesta pasta.',
    title: 'Nova versão do Valen Skydive v', update: 'Atualizar e reiniciar', later: 'Mais tarde', view: 'Ver versão', skip: 'Ignorar esta versão',
    install: 'Salve seu trabalho. O Valen Skydive será reiniciado após baixar e verificar a atualização.',
    authorize: 'Salve seu trabalho. O sistema pedirá autorização de administrador para instalar a atualização verificada antes de reiniciar o Valen Skydive.',
    manual: 'Esta instalação exige uma atualização manual. Acesse a página de versões para baixar o instalador.',
    deferred: 'O Valen Skydive está ocupado. Conclua a atualização nas configurações quando puder.',
    failed: 'Falha na atualização. Verifique se há atualizações nas configurações.',
  },
  es: {
    offline: 'Selecciona el paquete. Guarda latest.json de la misma versión oficial en esta carpeta.',
    title: 'Nueva versión de Valen Skydive v', update: 'Actualizar y reiniciar', later: 'Más tarde', view: 'Ver versión', skip: 'Omitir esta versión',
    install: 'Guarda tu trabajo. Valen Skydive se reiniciará después de descargar y verificar la actualización.',
    authorize: 'Guarda tu trabajo. El sistema pedirá autorización de administrador para instalar la actualización verificada antes de reiniciar Valen Skydive.',
    manual: 'Esta instalación requiere una actualización manual. Visita la página de versiones para descargarla.',
    deferred: 'Valen Skydive está ocupado. Termina la actualización en Ajustes cuando puedas.',
    failed: 'Error de actualización. Vuelve a buscar actualizaciones en Ajustes.',
  },
}

export async function pickOfflineUpdate({ updater, language, show, platform = process.platform }) {
  const status = updater.status()
  if (!status.canImportOffline) return status
  const title = (Object.hasOwn(messages, language) ? messages[language] : messages.en).offline
  const extension = { darwin: 'dmg', win32: 'exe', linux: 'gz' }[platform]
  const picked = await show({
    title, message: title, properties: ['openFile'],
    filters: [{ name: 'Valen Skydive', extensions: [extension] }],
  })
  if (picked.canceled || !picked.filePaths?.[0]) return updater.status()
  return updater.importOfflineUpdate({ filePath: picked.filePaths[0] })
}

export function createUpdatePrompt({ status, language, available, show, apply, dismiss }) {
  let pending = null
  let shown = ''
  let stopped = false

  function schedule(delay = 0) {
    const next = status()
    if (stopped || pending || !next.automaticOffer || shown === next.offerId) return
    pending = setTimeout(() => {
      pending = null
      void present().catch(() => {}) // The window may have closed while the sheet was open.
    }, delay)
    pending.unref?.()
  }

  let presenting = false
  async function present() {
    const next = status()
    if (stopped || presenting || !next.automaticOffer || shown === next.offerId) return
    if (!available()) return schedule(5000)
    presenting = true
    const lang = language()
    const copy = Object.hasOwn(messages, lang) ? messages[lang] : messages.en
    try {
      const { response } = await show({
        type: 'info',
        message: copy.title + next.latestVersion,
        detail: !next.canDownload ? copy.manual : next.requiresAuthorization ? copy.authorize : copy.install,
        buttons: [next.canDownload ? copy.update : copy.view, copy.later, copy.skip],
        defaultId: 0,
        cancelId: 1,
      })
      const current = status()
      if (stopped || !current.automaticOffer || current.offerId !== next.offerId) return
      shown = next.offerId
      if (response !== 0) {
        dismiss(response === 2)
        return
      }
      let result
      try {
        result = await apply()
      } catch {
        if (!stopped) await show({ type: 'warning', message: copy.failed })
        return
      }
      if (!stopped && result?.action === 'deferred') await show({ type: 'info', message: copy.deferred })
    } finally {
      presenting = false
      schedule(5000)
    }
  }

  return {
    schedule,
    get presenting() { return presenting },
    dispose() {
      stopped = true
      clearTimeout(pending)
    },
  }
}

import { action } from './actions.mjs'
import { declined, parseControlNumberCommand, shortcut, withdrawn } from './local.mjs'

// Exact shortcuts only. The broad offline grammar must not swallow
// conditions or negate a user's model request ("scroll down if ...").
const point = /^(click|move|mark|circle|点击|移动|标注|圈出)\s*(-?\d+)\s*[,，]\s*(-?\d+)$/i
const more = /^(?:a (?:little|bit) more|scroll a little more|再多一点|再滚一点|再滚动一点)$/i
const quotedLabel = /^(click |circle |mark |点击|圈出|标注)\s*("[^"\n]*"|“[^”\n]*”|「[^」\n]*」)$/i

// The only two-step shortcut. Require a single matching pair and consume the
// whole command so a trailing condition or third action cannot be dropped.
const findQuery = /^(?:find then type "([^"“”「」]*)"|查找，然后输入“([^"“”「」]*)”)$/i

const chineseAddress = /^(?:请(?:帮我)?\s*)?(?:(在|用)\s*(?:Microsoft\s+)?Edge(?:\s*浏览器)?\s*(?:里|中)?\s*)?打开\s*(.+)$/i
const englishAddress = /^(?:please\s+)?open\s+(.+?)(?:\s+in\s+((?:Microsoft\s+)?Edge)(?:\s+browser)?)?$/i

// URL.parse silently encodes trailing instructions as part of a path. Only
// dispatch a single conservative ASCII token (or a percent-encoded address).
const delimiter = /[^a-z0-9._~:/?#\[\]@&=+%$*-]/i

function addressRequest(text) {
  const command = text.trim().replace(/[。！]$/, '')
  const chinese = chineseAddress.exec(command)
  const english = chinese ? null : englishAddress.exec(command)
  const address = chinese?.[2] ?? english?.[1] ?? ''
  return { address, edge: Boolean(chinese?.[1] ?? english?.[2]) }
}

export function withdrawnAddress(text) {
  const { address } = addressRequest(text)
  if (!/^(?:https?:\/\/|www\.)/i.test(address)) return false
  const tail = address.search(delimiter)
  return tail >= 0 && withdrawn(address.slice(tail))
}

export const SAFE_SITE_ALIASES = Object.freeze({
  b站: 'https://www.bilibili.com/',
  'b 站': 'https://www.bilibili.com/',
  bilibili: 'https://www.bilibili.com/',
  哔哩哔哩: 'https://www.bilibili.com/',
  github: 'https://github.com/',
  youtube: 'https://www.youtube.com/',
  油管: 'https://www.youtube.com/',
  知乎: 'https://www.zhihu.com/',
  zhihu: 'https://www.zhihu.com/',
  百度: 'https://www.baidu.com/',
  baidu: 'https://www.baidu.com/',
  google: 'https://www.google.com/',
  谷歌: 'https://www.google.com/',
  bing: 'https://www.bing.com/',
  必应: 'https://www.bing.com/',
  v2ex: 'https://www.v2ex.com/',
  小红书: 'https://www.xiaohongshu.com/',
  微博: 'https://weibo.com/',
  x: 'https://x.com/',
  twitter: 'https://x.com/',
  chatgpt: 'https://chatgpt.com/',
})

export function browserAddress(text) {
  if (typeof text !== 'string') return null
  const { address, edge } = addressRequest(text)
  if (!address || address.length > 2048) return null
  const siteKey = normalizeAppName(address)
  const siteUrl = SAFE_SITE_ALIASES[siteKey]
  if (
    siteUrl &&
    !APP_QUOTES_RE.test(text) &&
    !withdrawn(text) &&
    !declined(text) &&
    !APP_NEGATION_RE.test(text) &&
    !APP_CONDITION_OR_CHAIN_RE.test(text)
  ) {
    return { url: siteUrl, edge }
  }
  if (delimiter.test(address)) return null
  if (/%(?![a-f0-9]{2})|%(?:00|0a|0d)|[?]$/i.test(address)) return null
  const input = /^www\./i.test(address) ? 'https://' + address : address
  if (!/^https?:\/\/[^/]/i.test(input)) return null
  const url = URL.parse(input)
  if (!url || url.username || url.password) return null
  return { url: url.href, edge }
}

// Conservative 1-to-1 bilingual names & common short names for unambiguous apps.
// Still matched strictly against the scanned system directory (never guessed).
export const SAFE_APP_ALIASES = Object.freeze({
  chrome: Object.freeze(['google chrome']),
  谷歌浏览器: Object.freeze(['google chrome']),
  edge: Object.freeze(['microsoft edge']),
  'edge 浏览器': Object.freeze(['microsoft edge']),
  edge浏览器: Object.freeze(['microsoft edge']),
  safari: Object.freeze(['safari']),
  'safari 浏览器': Object.freeze(['safari']),
  safari浏览器: Object.freeze(['safari']),
  firefox: Object.freeze(['firefox', 'mozilla firefox']),
  火狐: Object.freeze(['firefox', 'mozilla firefox']),
  火狐浏览器: Object.freeze(['firefox', 'mozilla firefox']),
  arc: Object.freeze(['arc']),
  vscode: Object.freeze(['visual studio code']),
  'vs code': Object.freeze(['visual studio code']),
  cursor: Object.freeze(['cursor']),
  终端: Object.freeze(['terminal']),
  iterm: Object.freeze(['iterm', 'iterm2']),
  iterm2: Object.freeze(['iterm', 'iterm2']),
  活动监视器: Object.freeze(['activity monitor']),
  计算器: Object.freeze(['calculator']),
  备忘录: Object.freeze(['notes']),
  提醒事项: Object.freeze(['reminders']),
  日历: Object.freeze(['calendar']),
  通讯录: Object.freeze(['contacts']),
  邮件: Object.freeze(['mail']),
  信息: Object.freeze(['messages']),
  照片: Object.freeze(['photos']),
  音乐: Object.freeze(['music']),
  播客: Object.freeze(['podcasts']),
  地图: Object.freeze(['maps']),
  词典: Object.freeze(['dictionary']),
  系统设置: Object.freeze(['system settings', 'system preferences']),
  系统偏好设置: Object.freeze(['system settings', 'system preferences']),
  访达: Object.freeze(['finder']),
  预览: Object.freeze(['preview']),
  文本编辑: Object.freeze(['textedit']),
  pages: Object.freeze(['pages']),
  'pages 文稿': Object.freeze(['pages']),
  numbers: Object.freeze(['numbers']),
  'numbers 表格': Object.freeze(['numbers']),
  keynote: Object.freeze(['keynote']),
  'keynote 讲演': Object.freeze(['keynote']),
  word: Object.freeze(['microsoft word']),
  excel: Object.freeze(['microsoft excel']),
  ppt: Object.freeze(['microsoft powerpoint']),
  powerpoint: Object.freeze(['microsoft powerpoint']),
  wps: Object.freeze(['wps office', 'wpsoffice']),
  微信: Object.freeze(['wechat']),
  企业微信: Object.freeze(['wecom']),
  飞书: Object.freeze(['feishu', 'lark']),
  钉钉: Object.freeze(['dingtalk']),
  腾讯会议: Object.freeze(['tencent meeting', 'voov meeting']),
  qq: Object.freeze(['qq']),
  记事本: Object.freeze(['notepad']),
})

const APP_QUOTES_RE = /["'“”‘’「」『』`]/
const APP_CONDITION_OR_CHAIN_RE =
  /如果|假如|要是|除非|仅当|只在|然后|接着|之后|并且|再(?:点|输入|按|打开|切换)|[,，;；?？]|\b(?:if|unless|when|while|whether|then|and|or)\b/i
const APP_NEGATION_RE =
  /(?:^|[\s,，])(?:不要|别|不用|不打开|别打开|不切换|别切|停止|取消)|(?:\b(?:do not|don['’]?t|never|not|cancel|stop|skip)\b)/i
const APP_UNSAFE_CHARS_RE = /[/\\:|&$`<>*\x00-\x1f]/
const APP_URL_RE = /^(?:https?:\/\/|www\.|file:|javascript:|mailto:|ms-settings:)/i

const APP_OPEN_ZH_RE = /^(?:(?:请(?:帮我)?|帮我|麻烦(?:你)?(?:帮我)?)\s*)?(?:打开|启动)\s*(.+)$/
const APP_SWITCH_ZH_RE = /^(?:(?:请(?:帮我)?|帮我|麻烦(?:你)?(?:帮我)?)\s*)?(?:切换到|切换应用|切到|转到)\s*(.+)$/
const APP_OPEN_EN_RE =
  /^(?:(?:(?:could|can|would)\s+you\s+(?:please\s+)?)?(?:please\s+)?)?(?:open|launch|start)\s+(.+)$/i
const APP_SWITCH_EN_RE =
  /^(?:(?:(?:could|can|would)\s+you\s+(?:please\s+)?)?(?:please\s+)?)?(?:switch\s+to|focus|activate)\s+(.+)$/i

export function normalizeAppName(name) {
  return String(name ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function appNameKey(name) {
  return normalizeAppName(String(name ?? '').normalize('NFKC'))
}

export function parseAppCommand(text) {
  if (typeof text !== 'string') return null
  const raw = text.normalize('NFC').trim()
  if (!raw || raw.length > 120 || /[\r\n]/.test(raw)) return null
  if (APP_QUOTES_RE.test(raw)) return null
  if (withdrawn(raw) || declined(raw) || APP_NEGATION_RE.test(raw) || APP_CONDITION_OR_CHAIN_RE.test(raw)) return null
  if (browserAddress(raw)) return null

  const cleaned = raw.replace(/[。.!！]$/, '').trim()
  if (!cleaned) return null

  let op = null
  let query = ''
  const zhOpen = APP_OPEN_ZH_RE.exec(cleaned)
  if (zhOpen) {
    op = 'open'
    query = zhOpen[1]
  } else {
    const zhSwitch = APP_SWITCH_ZH_RE.exec(cleaned)
    if (zhSwitch) {
      op = 'switch'
      query = zhSwitch[1]
    } else {
      const enOpen = APP_OPEN_EN_RE.exec(cleaned)
      if (enOpen) {
        op = 'open'
        query = enOpen[1]
      } else {
        const enSwitch = APP_SWITCH_EN_RE.exec(cleaned)
        if (enSwitch) {
          op = 'switch'
          query = enSwitch[1]
        }
      }
    }
  }
  if (!op) return null
  query = query.trim()
  if (!query || query.length > 80 || query.startsWith('.') || query.startsWith('-')) return null
  if (APP_URL_RE.test(query) || APP_UNSAFE_CHARS_RE.test(query)) return null
  return { op, query }
}

export function matchKnownAppEntry(knownApps, query) {
  const list = Array.isArray(knownApps) ? knownApps : Array.isArray(knownApps?.apps) ? knownApps.apps : null
  const normalized = appNameKey(query)
  if (!list || !normalized) return { status: 'not_found', query }

  const candidates = new Set([normalized])
  const aliasTargets = Object.hasOwn(SAFE_APP_ALIASES, normalized) ? SAFE_APP_ALIASES[normalized] : null
  if (aliasTargets) {
    for (const target of aliasTargets) candidates.add(target)
  }

  const matched = []
  const seenPaths = new Set()
  for (const app of list) {
    if (!app || typeof app.name !== 'string' || typeof app.path !== 'string') continue
    if (seenPaths.has(app.path)) continue
    const names = [appNameKey(app.name)]
    if (Array.isArray(app.aliases)) {
      for (const alias of app.aliases) {
        const norm = appNameKey(alias)
        if (norm) names.push(norm)
      }
    }
    if (names.some((n) => candidates.has(n))) {
      seenPaths.add(app.path)
      matched.push(app)
    }
  }

  if (matched.length === 0) return { status: 'not_found', query }
  if (matched.length === 1) return { status: 'unique', query, app: matched[0] }
  return { status: 'ambiguous', query, matches: matched }
}

const APP_NAME_PREFIXES = [
  /^(?:应用程序|应用|软件)(?:\s+|(?=[a-z\uff21-\uff3a\uff41-\uff5a]))(.+)$/i,
  /^the\s+app(?:lication)?\s+(.+)$/i,
]
const APP_NAME_SUFFIXES = [
  /^(.+?)\s*(?:应用程序|应用|软件)$/,
  /^(?:the\s+)?(.+?)\s+app(?:lication)?$/i,
]

function appNameWithoutDescriptor(query, descriptors) {
  for (const descriptor of descriptors) {
    const name = descriptor.exec(query)?.[1].trim()
    if (name && !name.endsWith('的') && !/^[.-]/.test(name)) return name
  }
  return query
}

export function matchAppRequest(knownApps, query) {
  const exact = matchKnownAppEntry(knownApps, query)
  if (exact.status !== 'not_found') return exact
  const withoutPrefix = appNameWithoutDescriptor(query, APP_NAME_PREFIXES)
  const prefixMatch = withoutPrefix === query ? exact : matchKnownAppEntry(knownApps, withoutPrefix)
  if (prefixMatch.status !== 'not_found') return prefixMatch
  const withoutSuffix = appNameWithoutDescriptor(withoutPrefix, APP_NAME_SUFFIXES)
  if (withoutSuffix !== withoutPrefix) {
    return matchKnownAppEntry(knownApps, withoutSuffix)
  }
  // Keep adjacent Chinese names such as 应用飞书, after checking the literal title.
  const joinedName = /^(?:应用程序|应用)(\p{Script=Han}.*)$/u.exec(query)?.[1]
  if (joinedName) {
    const joined = matchKnownAppEntry(knownApps, joinedName)
    if (joined.status !== 'not_found') return joined
  }
  return prefixMatch
}

export function quickPlan(text, cfg, previous, now = performance.now(), knownApps = cfg?.knownApps) {
  if (!cfg.desktop || !['vision', 'local'].includes(cfg.mode)) return null
  const s = text.trim().replace(/[。.!！]$/, '')
  const done = { name: 'done', text: '已完成' }
  const one = (a) => [action(a), done]
  if (more.test(s)) {
    if (cfg.quick !== false && previous && now >= previous.time && now - previous.time < 15000)
      return one(
        previous.axis === 'x'
          ? { name: 'scroll', dx: previous.direction * 200 }
          : { name: 'scroll', dy: previous.direction * 200 },
      )
    // The offline grammar would otherwise interpret "scroll a little more" as down.
    if (cfg.mode === 'local') throw Error('请指定向上或向下滚动')
    return null
  }
  if (cfg.quick === false) return null
  const find = cfg.mode === 'vision' && findQuery.exec(text.trim())
  if (find) {
    const query = find[1] ?? find[2]
    if (!query.trim() || query.length > 120) throw Error('请提供 1 到 120 个字符的查找内容')
    return [action({ name: 'key', key: 'primary+f' }), action({ name: 'type', text: query }), done]
  }
  const quick = shortcut(s)
  if (quick) return one(quick)
  const numbered = parseControlNumberCommand(s)
  if (numbered && (numbered.name === 'controlNumbers' || numbered.explicit || cfg.mode === 'local' || cfg.localAx)) {
    const { explicit: _e, ...cmd } = numbered
    return [cmd, done]
  }
  const dest = point.exec(s)
  if (dest) {
    const name = /^(click|点击)$/i.test(dest[1]) ? 'click' : /^(move|移动)$/i.test(dest[1]) ? 'move' : 'mark'
    return one({ name, x: Number(dest[2]), y: Number(dest[3]) })
  }
  // Only explicit quoted labels on a configured OCR route can avoid the model.
  // An ambiguous label stops locally instead of falling back to coordinates.
  const target = cfg.localOcr && quotedLabel.exec(s)
  if (target) {
    // Strip one layer only. Quotes or separators inside the label are literal.
    const label = target[2].slice(1, -1).trim()
    if (!label || label.length > 90) throw Error('请提供简短的控件文字')
    const gesture = /^(click |点击)$/i.test(target[1]) ? 'click' : 'mark'
    return [{ name: 'locate', gesture, label }, done]
  }
  if (knownApps) {
    const appCmd = parseAppCommand(text)
    if (appCmd) {
      const matched = matchAppRequest(knownApps, appCmd.query)
      if (matched.status === 'ambiguous') {
        throw Error(`找到多个同名应用「${appCmd.query}」，请先明确具体应用或手动操作`)
      }
      if (matched.status === 'unique') {
        return [
          {
            name: 'app',
            op: appCmd.op,
            query: matched.query,
            app: {
              name: matched.app.name,
              path: matched.app.path,
              appId: matched.app.appId,
              platform: matched.app.platform,
            },
            review: (appCmd.op === 'open' ? '打开应用：' : '切换应用：') + matched.app.name,
          },
          done,
        ]
      }
      const key = appNameKey(appCmd.query)
      const knownAppTitle =
        /^[a-z]/.test(key) &&
        (Object.hasOwn(SAFE_APP_ALIASES, key) || Object.values(SAFE_APP_ALIASES).some((names) => names.includes(key)))
      if (matched.query !== appCmd.query || knownAppTitle) {
        throw Error(`未找到应用「${matched.query}」，请核对应用名称`)
      }
    }
  }
  return null
}

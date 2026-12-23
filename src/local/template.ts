import { readFile } from 'node:fs/promises'
import { OD_NEXT_PROMPT_BUNDLE_SCHEMA_V1, parseOdNextPromptBundleV1 } from '../../design/packages/contracts/src/prompts/od-next-prompt-bundle.ts'
import { parseOdNextPromptBundleV2 } from '../../design/packages/contracts/src/prompts/od-next-prompt-bundle-v2.ts'

/** Only render user-authored text. Agent instructions and attachments never become page content. */
export function brief(source: string): string {
  let text = source.trim()
  if (text.startsWith('<open_design_prompt_bundle schema="' + OD_NEXT_PROMPT_BUNDLE_SCHEMA_V1 + '"')) {
    text = parseOdNextPromptBundleV1(text).userPrompt
  } else if (text.startsWith('<open_design_prompt_bundle')) {
    text = parseOdNextPromptBundleV2(text).userFirstPrompt
  } else if (text.startsWith('<open_design_request_turn')) {
    throw Error('本地模板无法执行多阶段创作指令，请切换模型。')
  } else if (text.startsWith('Follow the current user request.')) {
    // OD Next's compact resume payload ends with this heading after its production gate.
    const request = text.split(/^Current user request:\r?$/m)
    if (request.length < 2) throw Error('无法读取本次修改要求。')
    text = request.at(-1)!
  } else {
    text = text.split(/^# User request\s*$/mi).at(-1)!.split(/^## user\s*$/mi).at(-1)!
    text = text.split(/^#{1,3} (?:Attachments?|Files?|Project attachments?|Images?|Comments?)\b/mi)[0]!
  }
  return Array.from(text.trim()).slice(0, 1800).join('')
}

const templates = {
  'motion-frames': { name: '动态画面', pattern: /动态画面|动画|动效|视频|短片|motion|video/i },
  'image-poster': { name: '海报', pattern: /海报|封面|插画|图片|poster|illustration/i },
  'simple-deck': { name: '演示文稿', pattern: /演示文稿|幻灯片|路演|PPT|slides?|deck|presentation/i },
  dashboard: { name: '数据看板', pattern: /看板|仪表盘|数据大屏|dashboard|analytics/i },
  'saas-landing': { name: '落地页', pattern: /网站|落地页|首页|官网|网页|landing|website/i },
}
type Template = keyof typeof templates
export type Draft = {
  template: Template
  title: string
  subtitle: string
  sections: string[]
  color: string
}
const palette = new Map([
  ['蓝', '#2655ba'], ['绿', '#14735a'], ['紫', '#7950a2'], ['红', '#bf3833'],
  ['橙', '#ca5f2e'], ['粉', '#bd4674'], ['黄', '#b28013'], ['黑', '#252422'],
])
const truncate = (s: string, size: number) => Array.from(s).slice(0, size).join('')
const stripQuotes = (s: string) => s.trim().replace(/^[“「《"‘']|[”」》"’'。]$/gu, '')

/** A small deterministic editing vocabulary. It never interpolates an instruction into markup. */
export function revise(message: string, previous?: Draft): Draft {
  const template = (Object.keys(templates) as Template[]).find(id => templates[id].pattern.test(message))
    ?? previous?.template ?? 'saas-landing'
  const color = message.match(/#[\da-f]{6}(?![\da-f])/i)?.[0]
    ?? palette.get(message.match(/([蓝绿紫红橙粉黄黑])(?:色|调)/)?.[1] ?? '')
    ?? previous?.color ?? '#c96442'
  const heading = message.match(/(?:^|[^副])(?:主?标题|名字|名称|主题|\btitle)\s*(?:改为|改成|换成|设为|叫做?|为|是|[:：])\s*([^，,\n。；;]+)/i)?.[1]
  const quoted = message.match(/[「《“"]([^」》”"\n]+)[」》”"]/)?.[1]
  const subtitle = message.match(/(?:副标题|介绍|说明|subtitle)\s*(?:改为|改成|换成|设为|为|是|[:：])\s*([^，,\n。；;]+)/i)?.[1]
  const parts = message.split(/[，,。\n；;]+/).map(s => s.trim()).filter(Boolean)
  const first = parts.shift()?.replace(/^(?:请|帮我|为我|给我|我想要|我需要|生成|设计|制作|创建|做|一[个份张套页款]|关于|以|\s)+/, '')
    .replace(/(?:的)?(?:品牌官网|落地页|海报|演示文稿|幻灯片|网页|网站|封面|首页|动画|视频|短片|PPT)$/i, '')
  const title = stripQuotes(heading || previous?.title || quoted || first || templates[template].name)
  const copy = parts.filter(part => !/^(?:副?标题|主标题|名字|名称|主题|主色|配色|颜色|介绍|说明|title|subtitle|#[\da-f]{6}|[蓝绿紫红橙粉黄黑]色)/i.test(part))
  const lead = subtitle || previous?.subtitle || copy.shift() || ''
  return {
    template,
    title: truncate(title, 42),
    subtitle: truncate(stripQuotes(lead), 90),
    sections: previous?.sections ?? copy.slice(0, 4).map(line => truncate(line, 90)),
    color,
  }
}

const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

/** Reuse openhouse examples with all external dependencies omitted. */
export async function render(draft: Draft): Promise<string> {
  const {template, color} = draft
  if (!Object.hasOwn(templates, template) || !/^#[0-9a-f]{6}$/i.test(color)) throw Error('模板或配色无效。')
  const title = escapeText(draft.title)
  const subtitle = escapeText(draft.subtitle)
  const sections = draft.sections.map(escapeText)
  const url = new URL(`../design/design-templates/${template}/example.html`, import.meta.url)
  const skeleton = (await readFile(url, 'utf8'))
    .replace('lang="en"', 'lang="zh-CN"')
    .replaceAll(/#c96442|#c0563b/gi, color)
    .replace('</head>', '<style>h1,h2,.headline{overflow-wrap:anywhere;text-wrap:balance}</style></head>')
  let page: string
  switch (template) {
    case 'motion-frames':
      page = skeleton.replace('ANTHROPIC LABS — APR 17 · 2026', 'STUDIO / 001')
        .replace(/<div class="meta-tl">[\s\S]*?<div class="stage">/, '<div class="stage">')
        .replace('HOW IT WORKS', 'MOTION DESIGN')
        .replace('SIGNAL · LIVE', () => subtitle || 'SIGNAL · LIVE')
        .replace(/<span class="em">.*<\/span>/, () => `<span class="em">${title}</span>`)
        .replace('</style>', `.headline { font-size:clamp(20px,4vw,40px) } .chrome.bot>div:first-child{max-width:70%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style>`)
      break
    case 'image-poster':
      page = skeleton.replace('gpt-image-2', 'Edition 01')
        .replace(/(?:OpenDesign|openhouse) · Image/, 'Studio · Collection')
        .replace('.title {', '.title {line-height:1.16!important;padding-bottom:20px;')
        .replace(/<h1 class="title">.*<\/h1>/, () => `<h1 class="title">${title}</h1>`)
        .replace('Saved as PNG into the project folder.', () => subtitle)
      break
    case 'dashboard':
      page = skeleton.replace('◐ Pulse', '◐ Pulse · 示例数据')
        .replace('Overview · April 2026', () => title)
        .replace('Revenue · 30 days', () => subtitle || 'Revenue · 30 days')
        .replace('</style>', '@media(max-width:740px){body{display:block}.sidebar,.topbar .right{display:none}main{padding:0 12px}.kpis{gap:8px}.kpi{padding:10px}.panel{overflow:auto}} </style>')
      break
    case 'simple-deck': {
      const slides = [title, ...sections]
      if (slides.length < 2) slides.push(subtitle || '谢谢观看')
      const body = slides.map((line, i) =>
        `<section class="slide ${i === 0 ? 'title' : ''}" data-od-id="slide-${i+1}">
          <div class="eyebrow">${i === 0 ? 'PRESENTATION' : title}  /  0${i+1}</div>
          ${i === 0 ? `<h1>${line}</h1><p class="body">${subtitle}</p>` : `<h2>${line}</h2>`}
        </section>`).join('\n')
      page = skeleton.replace(/<body>[\s\S]*?1 \/ 6/, () => `<body>\n${body}\n<div class="counter" id="counter">1 / ${slides.length}`)
        .replace('← / → to navigate', '← / → 翻页')
        .replace('</style>', '.slide{padding:6vw}.slide h1{font-size:clamp(24px,min(6vw,8vh),84px);line-height:1.22}.slide h2{font-size:clamp(20px,min(4vw,5vh),44px);max-width:30ch}.slide .body{font-size:clamp(14px,2.5vw,22px)}</style>')
      break
    }
    case 'saas-landing': {
      const items = sections.length ? sections : ['项目介绍', '特色精选', '联系与合作']
      const features = items.map((line, i) =>
        `<div class="feature"><span class="num">0${i+1}</span><h3>${line}</h3></div>`).join('')
      page = skeleton.replace(/<body>[\s\S]*?<\/body>/, () => `<body>
        <div class="wrap">
          <header data-od-id="topnav"><span class="logo">◰  ${title}</span><nav><a href="#features">目录 ↓</a></nav></header>
          <section class="hero" data-od-id="hero">
            <div><h1>${title}</h1><p>${subtitle}</p><a class="btn-primary" href="#features">了解更多 ↘</a></div>
            <div class="art" role="presentation"></div>
          </section>
        </div>
        <section class="features" id="features" data-od-id="features">
          <div class="wrap feature-grid">${features}</div>
        </section>
        <footer>© ${title}</footer>
      </body>`).replace('</style>', `
        .hero{display:grid;gap:5vw;grid-template-columns:1.2fr 1fr;align-items:center;padding:8vh 0}
        .hero h1{line-height:1.15}.hero .btn-primary{display:inline-block;text-decoration:none;padding:12px 22px;border-radius:8px}
        .art{aspect-ratio:1;border-radius:50% 50% 8px 8px;background:
          repeating-radial-gradient(circle at 50% 74%,transparent 0 10px,var(--accent) 11px 12px,transparent 13px 17px),
          radial-gradient(circle at 50% 74%,var(--accent) 0 20%,transparent 20.3%),
          linear-gradient(150deg,color-mix(in srgb,var(--accent),white 65%),white)}
        header{border-bottom:1px solid var(--border)}nav{flex-shrink:0}.logo{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .feature{border-top:1px solid var(--accent);padding-top:15px;overflow-wrap:anywhere}
        @media(max-width:650px){.hero{grid-template-columns:1fr}.art{aspect-ratio:1.6}.hero h1{font-size:42px}}
        </style>`)
      break
    }
  }
  return page.replace(/<title>.*?<\/title>/, () => `<title>${title}</title>`)
}

export function kind(draft: Draft) {
  return templates[draft.template].name
}

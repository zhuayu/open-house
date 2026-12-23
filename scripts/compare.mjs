import { createRequire } from 'node:module'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import assert from 'node:assert/strict'

const sharp = createRequire(import.meta.url)('../design/node_modules/.pnpm/node_modules/sharp')
const base = new URL('../acceptance/', import.meta.url)
const results = []
const groups = {
  '桌面版': {home:'首页',systems:'个人设计体系',plugins:'插件目录','cli-claude':'Claude Code 选中','cli-codex':'Codex 发现差异'},
  '对话': {'chat-turns':'两轮生成与预览','chat-history':'切换历史会话','chat-rich':'用户气泡和回复列表','chat-tools':'展开工具记录','chat-thinking':'展开思考记录','chat-code':'代码块与行内代码','chat-table':'表格与引用','chat-form':'需求确认表单','chat-form-next':'表单第二步','chat-draft':'输入草稿','chat-add':'添加附件菜单','chat-model':'切换模型菜单','chat-agents':'从对话打开执行设置'},
  '初次使用': {onboarding:'欢迎页',agents:'本机智能体', 'pick-model':'模型选择'},
  '首页与项目': {'home-web':'Web 首页',directory:'独立项目目录',community:'社区首屏',composer:'创作菜单',search:'全局搜索',projects:'项目列表'},
  '项目工作区': {studio:'HTML 预览','html-code':'HTML 源码',mobile:'移动端预览',viewport:'视口选项',export:'导出菜单',files:'文件列表','new-tab':'新建标签',markdown:'Markdown 编辑','md-preview':'Markdown 预览',css:'CSS 源码'},
  '设计体系': {'system-web':'个人体系', 'apple-detail':'设计体系编辑',newdesign:'新建设计体系',presets:'官方预设',apple:'Apple 详情'},
  '插件与技能': {marketplace:'插件市场',detail:'默认插件详情',skills:'技能目录',personal:'个人技能','add-skill':'添加技能'},
  '深链和别名': {project:'项目默认页',history:'历史会话初始加载',restored:'恢复历史会话',combined:'会话与文件',brands:'旧品牌目录','legacy-brand':'旧品牌详情','legacy-plugin':'旧插件详情','legacy-tasks':'旧自动化地址加载中','tasks-restored':'旧自动化地址加载完成',demo:'协作演示'},
  '设置': {general:'通用',models:'模型与提供商',byok:'自带密钥',instructions:'指令',memory:'记忆',media:'媒体生成',mcp:'MCP',privacy:'隐私',about:'关于',harness:'Harness 高级设置'},
  '自动化与集成': {tasks:'自动化','task-create':'新建自动化',integrations:'集成','add-server':'添加 MCP 服务'},
}
const notes = {
  'chat-turns':'同一段真实的两轮 Harness 离线创作记录，包含两条用户消息、两条助手消息和第二版 HTML。截图展示当前滚动位置。未使用外部文本服务。',
  'chat-history':'从真实两轮会话打开历史菜单。列表另有四个用于排版验收的固定会话。',
  'chat-model':'从真实会话打开模型切换面板。两边共享隔离服务的模型目录。',
  'chat-agents':'仅在无账户隔离环境中核对对话到执行设置的入口。日常启动的实际认证结果请查阅桌面版的 Claude 和 Codex 对照。',
  'cli-claude':'两个真实桌面窗口均选中 Claude Code。原版未自动找到 Codex 和内嵌 Harness，两端 CLI 列表长度不同。',
  'cli-codex':'真实桌面环境差异。左侧原版列为未安装。右侧复刻版已自动识别 ChatGPT 自带的 Codex 并选中。原版在单次请求中指定路径后也返回了 ok。',
  'tasks-restored':'两端都完成加载后再次对比 /tasks。两张截图使用同一套临时项目。',
  home:'桌面截图中，原版选择 Claude，复刻版选择 DeepSeek Harness。视频帧、提示语和光标均随时间变化。',
  agents:'两端分别测试本地模板连接并收到 ok。界面显示实际响应时间。',
  'pick-model':'两侧展示来自同一临时服务的模型目录和分别实测的响应耗时。',
  byok:'仅展示空白的 API 提供商表单。没有填入或保存凭据。',
  harness:'复刻版在高级设置中增加本机模型地址和 ID。两侧都滚到了底部，内容高度不同，此组单列为功能差异。',
  community:'断网条件下的社区列表，未加载远程服务或测试在线发布。',
  demo:'原版协作演示页，使用内置示例，未进行真实账号同步。',
  history:'会话深链首次打开期间的过渡状态，加载完成后请参看「恢复历史会话」。',
  'legacy-tasks':'捕获于 /tasks 加载期间，存在过渡动画差异。可对照「旧自动化地址加载完成」。',
  'apple-detail':'直接访问 /design-systems/apple，对应的编辑界面与官方预设的展示面板不同。',
}
for (const [group,names] of Object.entries(groups)) for (const [id,title] of Object.entries(names)) {
  const surface = group==='桌面版' ? 'desktop':'web'
  const prefix = surface==='desktop'?'':'web/'
  const images = await Promise.all(['reference','open-house'].map(async name => {
    const bytes = await readFile(new URL(prefix+id+'-'+name+'.jpg',base))
    const {data,info} = await sharp(bytes).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true})
    return {data,info,bytes}
  }))
  const [a,b] = images
  const {width,height,channels} = a.info
  for (const img of images) assert.deepEqual([img.info.width,img.info.height,img.info.channels],surface==='desktop'?[2560,1800,3]:[1280,720,3])
  let changed = 0, above8 = 0, max = 0
  const areas = new Map()
  let left=width,top=height,right=0,bottom=0
  for (let i=0;i<a.data.length;i+=channels) {
    const delta = Math.max(Math.abs(a.data[i]-b.data[i]), Math.abs(a.data[i+1]-b.data[i+1]), Math.abs(a.data[i+2]-b.data[i+2]))
    if (delta===0) continue
    changed++
    if (delta>8) above8++
    max = Math.max(max,delta)
    const x = (i/channels)%width
    const y = Math.floor(i/channels/width)
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y)
    if(id.startsWith('chat-')){
      const region=x>=640?'右侧预览区':y>=570?'底部输入区':x>=608?'两栏交界处':'左侧消息区'
      areas.set(region,(areas.get(region)??0)+1)
      continue
    }
    if(id!=="home") continue
    const area = id==='home' && x>750 && x<2250
      ? y>450 && y<590 ? '标题光标' : y>675 && y<760 ? '轮播提示与输入框边缘'
        : y>825 && y<915 ? '智能体图标和状态' : y>1090 && x<1020 ? '视频缩略图' : '其他区域'
      : '其他区域'
    areas.set(area,(areas.get(area)??0)+1)
  }
  const total = width*height
  let note=notes[id]
  if (id.startsWith('chat-')){
    note ??= '使用同一份固定消息和第二版 HTML，核对消息样式及交互状态。'
    if (changed) {
      assert.equal([...areas.values()].reduce((a,b)=>a+b,0),changed)
      note += '全图差异分布为'+[...areas.entries()].map(([area,n])=>area+' '+n+' 像素').join('、')+'。'
    }
  }
  results.push({id,title,prefix,surface,group,note,width,height,total,changed,above8,max,
    bounds:changed?[left,top,right,bottom]:null,exactPercent:Number((100*(total-changed)/total).toFixed(4)),
    bytesEqual:a.bytes.equals(b.bytes),areas:Object.fromEntries(areas)})
}
const files=(await readdir(new URL('web/',base))).filter(file=>file.endsWith('.jpg')).sort()
assert.deepEqual(results.filter(r=>r.surface==='web').flatMap(r=>['reference','open-house'].map(name=>r.id+'-'+name+'.jpg')).sort(),files)
for(const r of results) console.log(r.id,r.exactPercent,r.changed,r.bytesEqual?'identical':r.bounds)
for(const surface of ['desktop','web']){
  const list=results.filter(r=>r.surface===surface)
  console.log(surface,list.length,'byte-identical',list.filter(r=>r.bytesEqual).length)
}
console.log(results[0].areas)
await writeFile(new URL('comparison.json',base),JSON.stringify(results,null,2)+'\n')
await writeFile(new URL('comparison.js',base),'window.measurements = '+JSON.stringify(results,null,2)+'\n')

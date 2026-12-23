// ==== 生成区开始（scripts/gen-miniapp-providers.mjs，勿手改）====
// 平台目录 —— 由 src/data/providers.ts 生成（唯一源），改平台请改源文件后重跑生成脚本
const PROVIDERS = [
  { id:'openai', name:'OpenAI', short:'OpenAI', cat:'文本大模型', url:'https://platform.openai.com/usage', checkin:'', color:'#10a37f', initials:'OA', note:'官方 Usage API 可用（需 Admin Key），仅只读查询。' },
  { id:'anthropic', name:'Anthropic Claude', short:'Claude', cat:'文本大模型', url:'https://console.anthropic.com/settings/usage', checkin:'', color:'#d97757', initials:'CL', note:'控制台可查看用量；Admin API 需单独申请。' },
  { id:'gemini', name:'Google Gemini', short:'Gemini', cat:'文本大模型', url:'https://aistudio.google.com/app/apikey', checkin:'https://aistudio.google.com/app/apikey', color:'#4285f4', initials:'GE', note:'AI Studio 提供免费额度，无公开用量 API，走手动录入。' },
  { id:'deepseek', name:'DeepSeek', short:'DeepSeek', cat:'文本大模型', url:'https://platform.deepseek.com', checkin:'https://platform.deepseek.com/top_up', color:'#4d6bfe', initials:'DS', note:'控制台查看余额，无公开用量 API。' },
  { id:'qwen', name:'通义千问', short:'通义', cat:'文本大模型', url:'https://bailian.console.aliyun.com/cn-beijing/model/market', checkin:'https://bailian.console.aliyun.com/', color:'#615ced', initials:'通', note:'API 地址中的 {WorkspaceId} 需替换为你的业务空间 ID；旧 dashscope.aliyuncs.com 域名仍可用。' },
  { id:'kim', name:'Moonshot Kimi', short:'Kimi', cat:'文本大模型', url:'https://platform.moonshot.cn', checkin:'https://platform.moonshot.cn/console/info', color:'#1a1a1a', initials:'K', note:'控制台查看余额与用量。' },
  { id:'doubao', name:'豆包 / 火山方舟', short:'豆包', cat:'文本大模型', url:'https://console.volcengine.com/ark', checkin:'https://www.doubao.com/', color:'#f04142', initials:'豆', note:'官方签到：电脑版左下角签到窗 / 头像 →「免费用豆包」，每日 200 额度、周一翻倍，30 天累计 8800（额度 30 天有效，手机端无入口）。API 用量在火山方舟控制台查看。' },
  { id:'workbuddy', name:'WorkBuddy', short:'WorkBuddy', cat:'文本大模型', url:'https://www.workbuddy.cn/', checkin:'https://www.workbuddy.cn/', color:'#0052d9', initials:'WB', note:'官方签到：客户端左下角头像 →「Buddy 加油站」，每日 100 积分，连签 7/14/28 天有额外奖励（积分当月有效，手机端无入口）。' },
  { id:'glm', name:'智谱 GLM', short:'GLM', cat:'文本大模型', url:'https://bigmodel.cn', checkin:'https://bigmodel.cn', color:'#3859ff', initials:'G', note:'开放平台查看余额。' },
  { id:'tencent', name:'腾讯云混元', short:'混元', cat:'文本大模型', url:'https://console.cloud.tencent.com/tokenhub', checkin:'', color:'#0052d9', initials:'腾', note:'腾讯云 TokenHub（混元 Hy 系列），OpenAI 兼容接口；控制台查看用量。' },
  { id:'siliconflow', name:'SiliconFlow 硅基流动', short:'硅基流动', cat:'文本大模型', url:'https://cloud.siliconflow.cn', checkin:'', color:'#7c3aed', initials:'SF', note:'聚合多模型平台，控制台查看余额，无公开用量 API。' },
  { id:'baichuan', name:'百川智能', short:'百川', cat:'文本大模型', url:'https://platform.baichuan-ai.com', checkin:'', color:'#2563eb', initials:'百', note:'开放平台控制台查看用量。' },
  { id:'minimax', name:'MiniMax 稀宇', short:'MiniMax', cat:'文本大模型', url:'https://platform.minimaxi.com/user-center', checkin:'', color:'#0f172a', initials:'MM', note:'开放平台控制台查看余额；也提供语音/视频模型。' },
  { id:'stepfun', name:'阶跃星辰', short:'阶跃', cat:'文本大模型', url:'https://platform.stepfun.com', checkin:'', color:'#6366f1', initials:'阶', note:'阶跃星辰开放平台。' },
  { id:'xai', name:'xAI Grok', short:'Grok', cat:'文本大模型', url:'https://console.x.ai/', checkin:'', color:'#111827', initials:'X', note:'X 旗下 Grok 模型开放平台。' },
  { id:'mistral', name:'Mistral AI', short:'Mistral', cat:'文本大模型', url:'https://console.mistral.ai/usage', checkin:'', color:'#fa500e', initials:'MI', note:'欧洲开源模型厂商，控制台查看用量。' },
  { id:'cohere', name:'Cohere', short:'Cohere', cat:'文本大模型', url:'https://dashboard.cohere.com/', checkin:'', color:'#d0ff5e', initials:'CO', note:'企业文本模型与嵌入。' },
  { id:'groq', name:'Groq', short:'Groq', cat:'文本大模型', url:'https://console.groq.com/', checkin:'', color:'#f55036', initials:'GR', note:'高速推理服务，控制台查看配额。' },
  { id:'together', name:'Together AI', short:'Together', cat:'文本大模型', url:'https://api.together.ai/', checkin:'', color:'#f26522', initials:'TA', note:'多模型推理平台。' },
  { id:'openrouter', name:'OpenRouter', short:'OpenRouter', cat:'文本大模型', url:'https://openrouter.ai/activity', checkin:'', color:'#6366f1', initials:'OR', note:'聚合多厂商模型的统一 API 网关。' },
  { id:'inferbase', name:'Inferbase', short:'Inferbase', cat:'文本大模型', url:'https://inferbase.ai/docs/observability/usage', checkin:'', color:'#0ea5e9', initials:'IB', note:'智能路由网关：model 用 auto 自动选模型。免费档每月 5,000 次请求；每天 100 次托管请求 + $0.50 托管模型额度，免绑卡。托管模型输出价上限 $2/1M tokens、单次输入 8192 / 输出 1024 tokens、60 rpm/Key、托管 10 rpm/组织。余额与用量可自动同步；新 Key 需先在 Key 管理页点健康检查做真实冒烟，通过后才启用对话路线。' },
  { id:'oneai', name:'One AI API Key', short:'One AI', cat:'文本大模型', url:'https://oneaiapikey.com/', checkin:'', color:'#0891b2', initials:'OK', note:'一个 Key 通吃多家模型：OpenAI 兼容（另有 Anthropic 兼容入口 https://api.oneaiapikey.com，根域名）。注册送 $10 不过期、免绑卡；免费模型（id 以 :free 结尾）每天 100 次请求 + 500 万 tokens（00:00 UTC 重置，全账户共享）。无公开余额接口，余额与用量请在官网控制台查看后手动录入；App 内只有本机调用估算。新 Key 需先在 Key 管理页点健康检查做真实冒烟（查 /v1/models + 用免费模型发一条测试消息），通过后才启用对话路线。' },
  { id:'anyapi', name:'AnyAPI.ai', short:'AnyAPI', cat:'文本大模型', url:'https://anyapi.ai/', checkin:'', color:'#4f46e5', initials:'AA', note:'多模型聚合网关：OpenAI 兼容。免费档每天 100,000 AnyTokens、免绑卡，仅免费（基础）模型可用；API 调用受限，官网未公布具体限额。模型以 GET /v1/models 按你的 Key 动态拉取为准（官网无可核实的免费模型清单，不预置）。无公开余额接口，余额与用量请在官网控制台查看后手动录入；App 内只有本机调用估算。新 Key 需先在 Key 管理页点健康检查做真实冒烟（查 /v1/models + 发一条测试消息），实测通过后才启用对话路线并进入自动切换链。' },
  { id:'moma', name:'移动云 MoMA', short:'MoMA', cat:'文本大模型', url:'https://ecloud.10086.cn/api/page/maas/moma/apiKeyManage', checkin:'', color:'#0b7ac0', initials:'MM', note:'中国移动大模型聚合平台（模型广场按量网关）：OpenAI 兼容，一个 Key 通吃 300+ 模型，模型以 GET /v1/models 按你的 Key 动态拉取为准（不预置）。默认按量付费；另有独立的 2500 万免费试用（控制台模型广场领取，30 天有效，仅部分自营模型）。无公开余额接口，余额与用量请在 MoMA 控制台查看后手动录入；App 内只有本机调用估算。新 Key 需先在 Key 管理页点健康检查做真实冒烟（查 /v1/models + 优先挑九天自营模型发一条测试消息），通过后才启用对话路线；MoMA 是付费平台，不进入免费路线自动切换链。' },
  { id:'tokenrouter', name:'TokenRouter', short:'TokenRouter', cat:'文本大模型', url:'https://tokenrouter.com/', checkin:'', color:'#7c3aed', initials:'TR', note:'第三方中转网关（运营方 Artemis Tokenrouter Inc.）：OpenAI 兼容，请求数据会经 TokenRouter 及其上游服务商处理，不要跑敏感内容。模型只用精选清单 3 个（不拉全量目录）：免费模型 deepseek/deepseek-v4.1-flash-1017-free（$0、1M 上下文）与 nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free（$0、备选）置顶，同系列付费版 deepseek-v4.1-flash-1017 明确标价（约 $0.075–0.08 输入 / $0.30 输出 每百万 tokens）。免费额度未公布、无公开余额接口，余额与用量请在官网控制台查看后手动录入；App 内只有本机调用估算。免费模型随时可能下线，下线后如实显示不可用。新 Key 需先在 Key 管理页点健康检查做真实冒烟（用免费模型发一条测试消息），通过后才启用对话路线并进入免费路线自动切换链末位（只切免费模型，付费版永不被自动切入）。' },
  { id:'cursor', name:'Cursor', short:'Cursor', cat:'编程助手', url:'https://www.cursor.com/account/usage', checkin:'', color:'#111827', initials:'CU', note:'订阅账户在 Account 页查看用量。' },
  { id:'copilot', name:'GitHub Copilot', short:'Copilot', cat:'编程助手', url:'https://github.com/settings/copilot', checkin:'', color:'#24292f', initials:'GH', note:'GitHub Settings 查看请求配额。' },
  { id:'windsurf', name:'Windsurf', short:'Windsurf', cat:'编程助手', url:'https://windsurf.com/account', checkin:'', color:'#0ea5e9', initials:'WS', note:'AI 编程 IDE，订阅账户查看用量。' },
  { id:'claude-code', name:'Claude Code', short:'Claude Code', cat:'编程助手', url:'https://console.anthropic.com/settings/usage', checkin:'', color:'#d97757', initials:'CC', note:'Anthropic 命令行编程助手，走 Claude 订阅额度。' },
  { id:'codex', name:'OpenAI Codex', short:'Codex', cat:'编程助手', url:'https://chatgpt.com/', checkin:'', color:'#10a37f', initials:'CX', note:'OpenAI 编程 Agent，走 ChatGPT 订阅额度。' },
  { id:'tabnine', name:'Tabnine', short:'Tabnine', cat:'编程助手', url:'https://www.tabnine.com/account', checkin:'', color:'#1e293b', initials:'TN', note:'代码补全助手，订阅账户查看用量。' },
  { id:'replit', name:'Replit Agent', short:'Replit', cat:'编程助手', url:'https://replit.com/account', checkin:'', color:'#f26207', initials:'RP', note:'在线 IDE 与 AI Agent，订阅查看用量。' },
  { id:'sourcegraph', name:'Sourcegraph Cody', short:'Cody', cat:'编程助手', url:'https://sourcegraph.com/', checkin:'', color:'#4285f4', initials:'CY', note:'代码搜索与 AI 助手。' },
  { id:'midjourney', name:'Midjourney', short:'MJ', cat:'图像生成', url:'https://www.midjourney.com/account', checkin:'', color:'#111827', initials:'MJ', note:'订阅 Fast Hours 在 Account 页查看。' },
  { id:'stability', name:'Stability AI', short:'Stability', cat:'图像生成', url:'https://platform.stability.ai/account/credits', checkin:'', color:'#7c3aed', initials:'ST', note:'Stable Diffusion 系列图像模型。' },
  { id:'ideogram', name:'Ideogram', short:'Ideogram', cat:'图像生成', url:'https://ideogram.ai', checkin:'', color:'#ec4899', initials:'ID', note:'擅长文字渲染的图像生成模型。' },
  { id:'leonardo', name:'Leonardo AI', short:'Leonardo', cat:'图像生成', url:'https://app.leonardo.ai/', checkin:'', color:'#8b5cf6', initials:'LE', note:'游戏/设计向图像生成，订阅查看 tokens。' },
  { id:'dalle', name:'DALL·E (OpenAI)', short:'DALL·E', cat:'图像生成', url:'https://platform.openai.com/usage', checkin:'', color:'#10a37f', initials:'DE', note:'OpenAI 图像生成，与 GPT API 共用额度。' },
  { id:'flux', name:'FLUX (Black Forest)', short:'FLUX', cat:'图像生成', url:'https://bfl.ai', checkin:'', color:'#1e293b', initials:'FX', note:'高质量开源图像生成模型。' },
  { id:'sora', name:'Sora (OpenAI)', short:'Sora', cat:'视频生成', url:'https://chatgpt.com/', checkin:'', color:'#111827', initials:'SO', note:'OpenAI 视频生成，走 ChatGPT 订阅额度。' },
  { id:'runway', name:'Runway', short:'Runway', cat:'视频生成', url:'https://app.runwayml.com/', checkin:'', color:'#1e293b', initials:'RW', note:'AI 视频生成与编辑，订阅查看 credits。' },
  { id:'pika', name:'Pika', short:'Pika', cat:'视频生成', url:'https://pika.art/', checkin:'', color:'#8b5cf6', initials:'PK', note:'AI 视频生成工具，订阅查看额度。' },
  { id:'kling', name:'可灵 Kling', short:'可灵', cat:'视频生成', url:'https://klingai.kuaishou.com/', checkin:'', color:'#ff6600', initials:'KL', note:'快手可灵 AI 视频生成。' },
  { id:'hailuo', name:'海螺 AI', short:'海螺', cat:'视频生成', url:'https://hailuoai.com/', checkin:'', color:'#2563eb', initials:'HL', note:'MiniMax 旗下视频生成。' },
  { id:'elevenlabs', name:'ElevenLabs', short:'Eleven', cat:'语音音频', url:'https://elevenlabs.io/app/settings/usage', checkin:'https://elevenlabs.io/app/subscription', color:'#111827', initials:'EL', note:'控制台查看字符额度。' },
  { id:'whisper', name:'OpenAI Whisper', short:'Whisper', cat:'语音音频', url:'https://platform.openai.com/usage', checkin:'', color:'#10a37f', initials:'WH', note:'语音转文字，按音频时长计费。' },
  { id:'deepgram', name:'Deepgram', short:'Deepgram', cat:'语音音频', url:'https://console.deepgram.com/', checkin:'', color:'#7c3aed', initials:'DG', note:'实时语音识别与合成。' },
  { id:'sunno', name:'Suno AI', short:'Suno', cat:'语音音频', url:'https://suno.com/', checkin:'', color:'#ec4899', initials:'SU', note:'AI 音乐生成，订阅查看 credits。' },
  { id:'udio', name:'Udio', short:'Udio', cat:'语音音频', url:'https://www.udio.com/', checkin:'', color:'#0ea5e9', initials:'UD', note:'AI 音乐生成。' },
  { id:'perplexity', name:'Perplexity', short:'PPLX', cat:'搜索研究', url:'https://www.perplexity.ai', checkin:'', color:'#20808d', initials:'PX', note:'API 账户可查看余额。' },
  { id:'tavily', name:'Tavily', short:'Tavily', cat:'搜索研究', url:'https://app.tavily.com/', checkin:'', color:'#14b8a6', initials:'TV', note:'为 AI Agent 设计的搜索 API。' },
  { id:'serpapi', name:'SerpAPI', short:'SerpAPI', cat:'搜索研究', url:'https://serpapi.com/dashboard', checkin:'', color:'#f59e0b', initials:'SP', note:'搜索引擎结果 API，按调用次数计费。' },
  { id:'exa', name:'Exa AI', short:'Exa', cat:'搜索研究', url:'https://dashboard.exa.ai/', checkin:'', color:'#6366f1', initials:'EX', note:'神经搜索引擎 API。' },
  { id:'figma', name:'Figma AI', short:'Figma', cat:'设计工具', url:'https://www.figma.com', checkin:'', color:'#f24e1e', initials:'FG', note:'订阅账户查看 AI 额度。' },
  { id:'canva', name:'Canva AI', short:'Canva', cat:'设计工具', url:'https://www.canva.com/', checkin:'', color:'#00c4cc', initials:'CV', note:'在线设计工具，Magic Studio AI 功能。' },
  { id:'adobe', name:'Adobe Firefly', short:'Firefly', cat:'设计工具', url:'https://www.adobe.com/', checkin:'', color:'#ff0000', initials:'AF', note:'Adobe 生成式 AI，订阅查看生成额度。' },
  { id:'voyage', name:'Voyage AI', short:'Voyage', cat:'嵌入向量', url:'https://dashboard.voyageai.com/', checkin:'', color:'#8b5cf6', initials:'VA', note:'高质量嵌入与重排序模型。' },
  { id:'jina', name:'Jina AI', short:'Jina', cat:'嵌入向量', url:'https://jina.ai/', checkin:'', color:'#0ea5e9', initials:'JA', note:'嵌入、重排序与网页读取 API。' },
  { id:'local-ollama', name:'Ollama（本地）', short:'Ollama', cat:'本地模型', url:'https://ollama.com/', checkin:'', color:'#ffffff', initials:'OL', note:'本机 Ollama 服务，默认端口 11434；网关地址由本机实时探测，不可修改。' },
  { id:'local-comfyui', name:'ComfyUI（本地）', short:'ComfyUI', cat:'本地模型', url:'https://github.com/comfyanonymous/ComfyUI', checkin:'', color:'#1f9e7a', initials:'CF', note:'本机 ComfyUI 服务，默认端口 8188；网关地址由本机实时探测，不可修改。' },
  { id:'custom-endpoint', name:'自定义端点（OpenAI 兼容）', short:'自定义端点', cat:'文本大模型', url:'', checkin:'', color:'#64748b', initials:'自', note:'任意 OpenAI 兼容网关：填服务地址即可接入（如 dsh 独立网关、One API、LM Studio、本地转发端口）；Key 可留空，模型列表自动从端点拉取。' },
  { id:'voice-config', name:'语音配置（APP）', short:'语音配置', cat:'语音配置(APP)', url:'https://bailian.console.aliyun.com/?tab=model#/api-key', checkin:'', color:'#7c5cff', initials:'VC', note:'[语音配置(APP)] 专用于语音朗读/声音克隆的 API Key（如阿里云百炼 sk-）；AI 聊天不会调用，也不在该页展示。' },
]
// ==== 生成区结束 ====
const PROVIDER_MAP = {}
PROVIDERS.forEach(function (p) { PROVIDER_MAP[p.id] = p })

// 本地存储工具（小程序 wx.Storage）
const STORAGE_KEY = 'acm.mini.v1'
var DEFAULT_SETTINGS = {
  checkinReminder: true,
  alertDays: 7,
  defaultUnit: 'credit',
  monthlyBudget: 200,
  backupReminder: true
}
function load() {
  var state = { accounts: [], quotas: [], checkins: [], usage: [], settings: DEFAULT_SETTINGS }
  try {
    var raw = wx.getStorageSync(STORAGE_KEY)
    if (raw) {
      state.accounts = raw.accounts || []
      state.quotas = raw.quotas || []
      state.checkins = raw.checkins || []
      state.usage = raw.usage || []
      state.settings = Object.assign({}, DEFAULT_SETTINGS, raw.settings || {})
      if (raw.budget && !raw.settings) state.settings.monthlyBudget = raw.budget
    }
  } catch (e) {}
  return state
}
function save(state) {
  try { wx.setStorageSync(STORAGE_KEY, state) } catch (e) {}
}
function updateSettings(patch) {
  var state = load()
  state.settings = Object.assign({}, state.settings, patch)
  save(state)
  return state.settings
}
function today() {
  var d = new Date()
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
}

module.exports = { PROVIDERS, PROVIDER_MAP, load, save, updateSettings, today }

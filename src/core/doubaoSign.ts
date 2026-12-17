/**
 * 豆包网页端请求签名 a_bogus（字节安全 SDK bdms.js 自动加的参数）纯 TS 实现（v0.1.677）。
 *
 * 背景：豆包「每日签到」领取接口 POST /alice/ug/campaign/landing/checkin 不带
 * msToken/a_bogus 签名时一律回 710010702「系统错误」——与账号是飞书/个人无关，
 * 此前误读成「这个账号没有可领的签到活动」。官方活动页的请求由 bdms.js 签名，
 * 这里按同一套算法（与抖音网页版同源，豆包 page_id=26930、aid=497858）独立实现。
 *
 * 输入：即将发送的 query 字符串（不含 a_bogus、原样含百分号编码、msToken 已在里面）、
 * 请求体字符串（原样）、User-Agent（与请求头一致）。输出含随机噪声，每次不同。
 */

const ALPHABETS = {
  s3: 'ckdp1h4ZKsUB80/Mfvw36XIgR25+WQAlEi7NLboqYTOPuzmFjJnryx9HVGDaStCe',
  s4: 'Dkdpgh2ZmsQB80/MfvV36XI1R45-WUAlEixNLwoqYTOPuzKFjJnry79HbGcaStCe',
}
const SALT = 'dhzx'
const HEADER_MAGIC = [3, 82]
const SDK_VERSION = [1, 0, 1, 0]
const PAYLOAD_KEY = 0xd3
const FORTNIGHT_EPOCH_MS = 1721836800000
export const DOUBAO_PAGE_ID = 26930
export const DOUBAO_WEB_AID = 497858
const NOISE_MASKS = [0x91, 0x42, 0x2c]
const DATA_MASKS = [0x6e, 0xbd, 0xd3]
const FIELD_ORDER = [
  'L34', 'L44', 'L56', 'L61', 'L73', 'L29', 'L70', 'L45', 'L35', 'L49',
  'L38', 'L66', 'L51', 'L68', 'L28', 'L48', 'L64', 'L47', 'L30', 'L71',
  'L26', 'L55', 'L31', 'L69', 'L59', 'L40', 'L62', 'L63', 'L27', 'L72',
  'L41', 'L74', 'L57', 'L52', 'L42', 'L39', 'L33', 'L67', 'L53', 'L43',
  'L65', 'L46', 'L36', 'L24', 'L60', 'L32', 'L79', 'L80', 'L84', 'L85',
]
const DIGEST_CHAINS: Record<string, { slots: string[]; idx: [number, number]; canary: [number, number, number] }> = {
  query: { slots: ['L48', 'L49', 'L51'], idx: [9, 18], canary: [3, 11, 12] },
  body: { slots: ['L52', 'L53', 'L55'], idx: [10, 19], canary: [4, 8, 9] },
  user_agent: { slots: ['L56', 'L57', 'L59'], idx: [11, 21], canary: [5, 12, 13] },
}
const ENV_FLAGS = 1
const DETECT_FLAGS = 14
const NR_FLAGS = 0x01
const NR_TAG = [0, 0, 0, 0]
const TRIPWIRE_LOCKED = 3
const CALL_BUCKET = 6
const DEFAULT_BROWSER_INFO = '1920|947|1920|1032|1920|1032|1920|1080|Win32'
const HEADER_NOISE_BANDS: Record<string, number> = { chrome: 0, firefox: 40, safari: 81, edge: 125, huawei: 170, other: 210 }
const TRIPWIRE_SET = 0xb2
const TRIPWIRE_FREE = 0x4d

// ---------- SM3 ----------
function rotl(x: number, n: number): number {
  n %= 32
  return ((x << n) | (x >>> (32 - n))) >>> 0
}

export function sm3(data: Uint8Array): Uint8Array {
  const iv = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e]
  const ln = data.length
  const padded = new Uint8Array(ln + 1 + ((55 - ln) % 64 + 64) % 64 + 8)
  padded.set(data)
  padded[ln] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 4, (ln * 8) >>> 0)
  dv.setUint32(padded.length - 8, Math.floor(ln / 0x20000000))
  let v = [...iv]
  for (let off = 0; off < padded.length; off += 64) {
    const w: number[] = []
    for (let i = 0; i < 16; i++) w.push(dv.getUint32(off + i * 4))
    for (let j = 16; j < 68; j++) {
      const x = (w[j - 16] ^ w[j - 9] ^ rotl(w[j - 3], 15)) >>> 0
      w.push((x ^ rotl(x, 15) ^ rotl(x, 23) ^ rotl(w[j - 13], 7) ^ w[j - 6]) >>> 0)
    }
    let [a, b, c, d, e, f, g, h] = v
    for (let j = 0; j < 64; j++) {
      const t = j < 16 ? 0x79cc4519 : 0x7a879d8a
      const ss1 = rotl((rotl(a, 12) + e + rotl(t, j)) >>> 0, 7)
      const ss2 = (ss1 ^ rotl(a, 12)) >>> 0
      const ff = j < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (a & c) | (b & c)) >>> 0
      const gg = j < 16 ? (e ^ f ^ g) >>> 0 : ((e & f) | (~e & g)) >>> 0
      const tt1 = (ff + d + ss2 + ((w[j] ^ w[j + 4]) >>> 0)) >>> 0
      const tt2 = (gg + h + ss1 + w[j]) >>> 0
      d = c; c = rotl(b, 9); b = a; a = tt1
      h = g; g = rotl(f, 19); f = e; e = (tt2 ^ rotl(tt2, 9) ^ rotl(tt2, 17)) >>> 0
    }
    v = v.map((x, i) => (x ^ [a, b, c, d, e, f, g, h][i]) >>> 0)
  }
  const out = new Uint8Array(32)
  const odv = new DataView(out.buffer)
  v.forEach((x, i) => odv.setUint32(i * 4, x))
  return out
}

// ---------- SDK 小件 ----------
function rc4(key: number[], data: Uint8Array): Uint8Array {
  const box = new Array(256)
  for (let i = 0; i < 256; i++) box[255 - i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j * box[i] + j + key[i % key.length]) % 256
    ;[box[i], box[j]] = [box[j], box[i]]
  }
  const out = new Uint8Array(data.length)
  let i = 0; j = 0
  for (let index = 0; index < data.length; index++) {
    i = (i + 1) % 256
    j = (j + box[i]) % 256
    ;[box[i], box[j]] = [box[j], box[i]]
    out[index] = data[index] ^ box[(box[i] + box[j]) % 256]
  }
  return out
}

function encodeBase64(data: Uint8Array, alphabet: 's3' | 's4' = 's4'): string {
  const table = ALPHABETS[alphabet]
  let out = ''
  for (let offset = 0; offset < data.length; offset += 3) {
    const chunk = data.slice(offset, offset + 3)
    const block = (chunk[0] << 16) | ((chunk[1] ?? 0) << 8) | (chunk[2] ?? 0)
    const chars = chunk.length + 1
    for (let k = 0; k < chars; k++) out += table[(block >> (18 - 6 * k)) & 0x3f]
  }
  out += '='.repeat((4 - (out.length % 4)) % 4)
  return out
}

function jsBytes(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code & 0xff00) out.push(code >> 8)
    out.push(code & 0xff)
  }
  return new Uint8Array(out)
}

function leBytes(value: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => Math.floor(value / 2 ** (8 * i)) & 0xff)
}

function canary(digest: Uint8Array, offset: number, sentinel: number, fallback: number): number {
  for (let i = offset; i < digest.length; i++) if (digest[i] !== sentinel) return digest[i]
  return fallback
}

const utf8 = (s: string) => new TextEncoder().encode(s)
function digestOf(text: string): Uint8Array {
  return sm3(sm3(utf8(text + SALT)))
}
function userAgentDigest(ua: string): Uint8Array {
  const key = [Math.floor(ENV_FLAGS / 256), ENV_FLAGS % 256, DETECT_FLAGS % 256]
  const sealed = rc4(key, jsBytes(ua.trim()))
  return sm3(utf8(encodeBase64(sealed, 's3')))
}

// ---------- 噪声 ----------
type Rng = () => number
function familyOf(ua: string): string {
  const s = ua.toLowerCase()
  for (const name of ['edg', 'huawei', 'firefox', 'chrome', 'safari']) {
    if (s.includes(name)) return name === 'edg' ? 'edge' : name
  }
  return 'other'
}
function headerNoise(ua: string, rng: Rng): number {
  const base = HEADER_NOISE_BANDS[familyOf(ua)] ?? HEADER_NOISE_BANDS.other
  return (base + Math.floor(rng() * 40)) & 0xff
}
function probeNoise(rng: Rng): number {
  const value = Math.floor(rng() * 240)
  return value > 109 ? value + (value % 2) + 1 : value
}
function tripwireNoise(rng: Rng): number {
  return (Math.floor(rng() * 255) & TRIPWIRE_FREE) | TRIPWIRE_SET
}
function maskPair(pair: number[], rng: Rng, low?: number, high?: number): number[] {
  const noise = Math.floor(rng() * 65535)
  const lo = (low === undefined ? noise & 0xff : low) & 0xff
  const hi = (high === undefined ? (noise >> 8) & 0xff : high) & 0xff
  return [
    (lo & 0xaa) | (pair[0] & 0x55),
    (lo & 0x55) | (pair[0] & 0xaa),
    (hi & 0xaa) | (pair[1] & 0x55),
    (hi & 0x55) | (pair[1] & 0xaa),
  ]
}
function expandNoise(body: Uint8Array, rng: Rng): Uint8Array {
  const out: number[] = []
  for (let offset = 0; offset < body.length; offset += 3) {
    const group = body.slice(offset, offset + 3)
    if (group.length < 3) {
      out.push(group[0])
      if (group.length > 1 && group[1]) out.push(group[1])
      continue
    }
    const noise = Math.floor(rng() * 1000) & 0xff
    for (let k = 0; k < 3; k++) out.push((noise & NOISE_MASKS[k]) | (group[k] & DATA_MASKS[k]))
    out.push((group[0] & NOISE_MASKS[0]) | (group[1] & NOISE_MASKS[1]) | (group[2] & NOISE_MASKS[2]))
  }
  return new Uint8Array(out)
}

export interface ABogusOptions { browserInfo?: string; pageId?: number; aid?: number; rng?: Rng; nowMs?: number }

/** 为一次请求算 a_bogus（未做百分号编码）。query 不含 a_bogus 本身。 */
export function doubaoABogus(userAgent: string, query: string, body = '', opts: ABogusOptions = {}): string {
  const rng = opts.rng ?? Math.random
  const now = opts.nowMs ?? Date.now()
  const browserInfo = opts.browserInfo ?? DEFAULT_BROWSER_INFO
  const pageId = opts.pageId ?? DOUBAO_PAGE_ID
  const aid = opts.aid ?? DOUBAO_WEB_AID
  const digests: Record<string, Uint8Array> = {
    query: digestOf(query), body: digestOf(body), user_agent: userAgentDigest(userAgent),
  }
  const fortnights = Math.floor((now - FORTNIGHT_EPOCH_MS) / (1000 * 60 * 60 * 24 * 14))
  const infoBytes = jsBytes(browserInfo)
  const tailBytes = jsBytes(`${(now + 3) & 0xff},`)
  const fields: Record<string, number> = {
    L24: 41, L26: fortnights, L27: CALL_BUCKET, L28: 3,
    L35: ENV_FLAGS & 0xff, L36: Math.floor(ENV_FLAGS / 256) & 0xff,
    L38: NR_FLAGS & 0xff, L39: (NR_FLAGS >> 8) & 0xff, L66: TRIPWIRE_LOCKED,
    L79: infoBytes.length & 0xff, L80: (infoBytes.length >> 8) & 0xff,
    L84: tailBytes.length & 0xff, L85: (tailBytes.length >> 8) & 0xff,
  }
  leBytes(now, 6).forEach((b, i) => { fields[`L${29 + i}`] = b })
  leBytes(DETECT_FLAGS, 4).forEach((b, i) => { fields[`L${44 + i}`] = b })
  NR_TAG.forEach((b, i) => { fields[`L${40 + i}`] = b })
  leBytes(now - 1, 6).forEach((b, i) => { fields[`L${60 + i}`] = b })
  leBytes(pageId, 4).forEach((b, i) => { fields[`L${67 + i}`] = b })
  leBytes(aid, 4).forEach((b, i) => { fields[`L${71 + i}`] = b })
  for (const [name, chain] of Object.entries(DIGEST_CHAINS)) {
    const d = digests[name]
    const values = [d[chain.idx[0]], d[chain.idx[1]], canary(d, ...chain.canary)]
    chain.slots.forEach((slot, i) => { fields[slot] = values[i] })
  }
  const version = [
    ...maskPair(SDK_VERSION.slice(0, 2), rng),
    ...maskPair(SDK_VERSION.slice(2), rng, probeNoise(rng), tripwireNoise(rng)),
  ]
  let checksum = 0
  for (const byte of version) checksum ^= byte
  for (const name of FIELD_ORDER) checksum ^= fields[name]
  const bodyBytes = new Uint8Array([
    ...FIELD_ORDER.map(name => fields[name]),
    ...infoBytes, ...tailBytes, checksum & 0xff,
  ])
  const header = new Uint8Array(maskPair(HEADER_MAGIC, rng, undefined, headerNoise(userAgent, rng)))
  const frame = expandNoise(bodyBytes, rng)
  const sealed = rc4([PAYLOAD_KEY], new Uint8Array([...version, ...frame]))
  return encodeBase64(new Uint8Array([...header, ...sealed]), 's4')
}

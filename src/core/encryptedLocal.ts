import { decryptLocalSecret, encryptLocalSecret, isLocalCipher } from './deviceKey'

/**
 * 设备密钥加密的本机 JSON 存储（v0.1.707，SEC-09/17/18）。
 *
 * 背景：远程设备令牌、随身桌面密码、网关令牌、邮件缓存此前明文放
 * localStorage。改存 deviceKey 的 L1 密文（与运营凭据同一把本机密钥、
 * 同一边界：防密文被单独捡走/同步泄露，不防能操作本机的人）。
 *
 * 同步读口径：多处调用方是同步读（组件 useState 初始化、邮件同步流程），
 * 加密/解密是异步的，故内存缓存 + 异步 hydrate：
 * - 存量明文 JSON：load() 同步可读（不锁人），hydrate() 时迁成密文回写；
 * - L1 密文：load() 在 hydrate 完成前返回 fallback，App 启动即 hydrate
 *   全部此类存储，组件挂载时再 hydrate 一次并刷新状态；
 * - save() 先更新内存、再串行加密落盘；未 hydrate 就 save 的整表覆盖
 *   风险靠「启动即 hydrate + 异步入口先 await hydrate」收口。
 * 解密失败（设备密钥缺失/损坏）：保留原密文不覆盖、load 返回 fallback，
 * 错误经 hydrate 抛出供界面明示，绝不静默清掉。
 */
export interface EncryptedJsonStore<T> {
  load: () => T
  save: (value: T) => void
  clear: () => void
  hydrate: () => Promise<T>
  isHydrated: () => boolean
  /** 落盘队列排空（单测与退出前用） */
  flush: () => Promise<void>
}

export function createEncryptedJsonStore<T>(key: string, fallback: () => T): EncryptedJsonStore<T> {
  let memory: T | null = null
  let hydrated = false
  let hydratePromise: Promise<T> | null = null
  let writeChain: Promise<void> = Promise.resolve()
  // 代际计数：clear 后在途 persist 不许把清掉的密文写回
  let generation = 0

  const readRaw = (): string | null => {
    try { return localStorage.getItem(key) } catch { return null }
  }

  const persist = (value: T): void => {
    const snapshot = JSON.stringify(value)
    const gen = generation
    writeChain = writeChain.then(async () => {
      if (gen !== generation) return
      const cipher = await encryptLocalSecret(snapshot)
      if (gen !== generation) return
      try { localStorage.setItem(key, cipher) } catch { /* 配额满：内存仍在，下次 save 再试 */ }
    }).catch(() => { /* 加密失败（设备密钥缺失）不覆盖原密文，内存保留 */ })
  }

  const store: EncryptedJsonStore<T> = {
    load: () => {
      if (memory !== null) return memory
      const raw = readRaw()
      if (raw && !isLocalCipher(raw)) {
        // 存量明文：同步可读，hydrate 时迁移
        try { memory = JSON.parse(raw) as T; return memory } catch { /* 损坏按空 */ }
      }
      return fallback()
    },
    save: (value) => {
      memory = value
      hydrated = true
      persist(value)
    },
    clear: () => {
      memory = fallback()
      hydrated = true
      generation++
      // 同步移除落盘：配额让路场景（邮件凭据写入）须当场腾出空间；
      // 在途 persist 靠代际计数作废，不会写回
      try { localStorage.removeItem(key) } catch { /* ignore */ }
    },
    hydrate: () => {
      if (hydrated && memory !== null) return Promise.resolve(memory)
      if (!hydratePromise) {
        hydratePromise = (async () => {
          const raw = readRaw()
          if (!raw) {
            if (memory === null) memory = fallback()
            hydrated = true
            return memory
          }
          if (isLocalCipher(raw)) {
            const plain = await decryptLocalSecret(raw)
            // hydrate 期间若已有更新的 save，以内存为准不回滚
            if (!hydrated || memory === null) {
              try { memory = JSON.parse(plain) as T } catch { memory = fallback() }
            }
            hydrated = true
            return memory
          }
          // 存量明文迁移：读入内存并加密回写，明文不留
          try { memory = JSON.parse(raw) as T } catch { memory = fallback() }
          hydrated = true
          persist(memory)
          await writeChain
          return memory
        })()
        hydratePromise.catch(() => { hydratePromise = null })
      }
      return hydratePromise
    },
    isHydrated: () => hydrated,
    flush: () => writeChain,
  }
  return store
}

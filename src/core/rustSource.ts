// v0.1.714 DUP-04：lib.rs 按域拆成 18 个模块后，源码守卫测试统一经此
// 读取「原 lib.rs 的全部代码」= lib.rs + 拆分模块拼接，断言口径与拆分前
// 只读 lib.rs 完全一致（dlna/mail_imap/translator/volc_realtime/
// identifier_migration 是拆分前就独立的模块，不在拼接内）。
// 新增桌面 Rust 模块时必须登记到 SPLIT_MODULES，否则 rustSource.test.ts
// 的目录对照守卫会红——防止新模块逃出源码守卫的视野。
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const RUST_SRC_DIR = join(process.cwd(), 'desktop/src-tauri/src')

export const SPLIT_MODULES = [
  'lib.rs',
  'net.rs',
  'plugin.rs',
  'skill_install.rs',
  'agent.rs',
  'agent_work.rs',
  'mcp_files.rs',
  'update.rs',
  'local_store.rs',
  'media.rs',
  'local_services.rs',
  'voice.rs',
  'local_models.rs',
  'shell.rs',
  'gateway.rs',
  'remote_tls.rs',
  'remote.rs',
  'screen_remote.rs',
  'desktop_remote.rs',
] as const

/** 拆分前就独立存在的模块，不属于原 lib.rs 守卫口径。 */
export const PRE_EXISTING_MODULES = [
  'main.rs',
  'dlna.rs',
  'identifier_migration.rs',
  'mail_imap.rs',
  'translator.rs',
  'volc_realtime.rs',
] as const

export function readRustSource(): string {
  return SPLIT_MODULES.map((f) => readFileSync(join(RUST_SRC_DIR, f), 'utf8')).join('\n')
}

export function listRustFiles(): string[] {
  return readdirSync(RUST_SRC_DIR).filter((f) => f.endsWith('.rs')).sort()
}

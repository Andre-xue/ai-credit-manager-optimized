// v0.1.708（BUG-09）：各端版本号必须与 package.json 一致，CI 守住，
// 不再出现 Cargo.toml 停在 0.1.171、Docker 标签 0.1.0 的对错版本问题。
import { readFileSync } from 'node:fs'

const want = JSON.parse(readFileSync('package.json', 'utf8')).version
const checks = [
  ['desktop/src-tauri/tauri.conf.json', JSON.parse(readFileSync('desktop/src-tauri/tauri.conf.json', 'utf8')).version],
  ['desktop/package.json', JSON.parse(readFileSync('desktop/package.json', 'utf8')).version],
  ['android/package.json', JSON.parse(readFileSync('android/package.json', 'utf8')).version],
  ['desktop/src-tauri/Cargo.toml', readFileSync('desktop/src-tauri/Cargo.toml', 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1]],
  ['Dockerfile', readFileSync('Dockerfile', 'utf8').match(/org\.opencontainers\.image\.version="([^"]+)"/)?.[1]],
]
let bad = 0
for (const [file, got] of checks) {
  if (got !== want) { console.error(`${file}: ${got} != package.json ${want}`); bad++ }
}
if (bad) process.exit(1)
console.log(`version consistency OK: ${want}`)

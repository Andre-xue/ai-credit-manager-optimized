// 翻译助手原生侧（v0.1.440）：全局快捷键（划词/截图/输入）、模拟复制取词、
// 截图框选 + macOS Vision 本地 OCR、权限真实查询、译文小窗与框选层窗口管理。
//
// macOS 能力全部走系统框架 FFI（CoreGraphics / CoreFoundation / ApplicationServices /
// Vision + libobjc 动态消息），不新增任何 crate 依赖：本地与 CI 的依赖树保持不动。
// 非 macOS 平台：快捷键与窗口照常，取词/截图/权限返回明确的「仅支持 macOS」结果。
//
// 事件（发给 main 窗口，宿主在 src/components/TranslatorHost.tsx）：
// - translator-hotkey { action: "selection" | "input" }
// - translator-shot-pending { x, y }（v0.1.577：框选松手后立刻发，宿主先弹识别中
//   小窗；OCR 段不再让用户对着无反馈的桌面等）
// - translator-shot-text { text, x, y }（OCR 完成，x/y 为选区中心/底部，逻辑点）
// - translator-error { message, x?, y? }
// 小窗数据：translator_show_pop 存入 POP_PAYLOAD 并向小窗发 translator-pop-data，
// 小窗启动时也会用 translator_pop_payload 主动拉一次，双保险。

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const POP_LABEL: &str = "translator-pop";
pub const CAPTURE_LABEL: &str = "translator-capture";

// ---------------- 本机诊断日志（v0.1.451） ----------------
// ~/.ai-credit-manager/translator/diag.log：每次快捷键触发、框选、截图、OCR
// 子进程的节点位与结果都记一行。全局快捷键/真机 OCR 无头验不了，Ethan 再
// 复现时靠这份日志定位断点。只记事件与长度/退出码，不记译文与原文内容。

fn diag_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager").join("translator").join("diag.log"))
}

fn utc_stamp(secs: u64) -> String {
    // unix 秒 → UTC YYYY-MM-DD HH:MM:SS（civil-from-days 算法，无外部依赖）
    let days = (secs / 86_400) as i64;
    let tod = secs % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}Z",
        year, m, d,
        tod / 3600, (tod % 3600) / 60, tod % 60
    )
}

fn unix_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn diag(event: &str, detail: &str) {
    let Some(path) = diag_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!("{} {} {}\n", utc_stamp(secs), event, detail.replace('\n', " "));
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(line.as_bytes());
    }
}

// ---------------- 共享状态 ----------------

struct HotkeyConfig {
    disable_fullscreen: bool,
}

static CONFIG: Mutex<HotkeyConfig> = Mutex::new(HotkeyConfig { disable_fullscreen: false });
static TRANSLATOR_SHORTCUTS: Mutex<Vec<Shortcut>> = Mutex::new(Vec::new());

// 权限查询诊断节流状态（v0.1.453；v0.1.464 起只剩官方两读数）：(ax, screen)
// 与上次落盘秒数。前端每 2.5 秒轮询一次权限命令，无节流会把 diag.log 刷爆；
// 状态变化必记、无变化最多每分钟一条。再带 current_exe 路径——运行的若不是
// /Applications 里的正本，一眼可见。
static LAST_PERM_DIAG: Mutex<Option<((bool, bool), u64)>> = Mutex::new(None);

// 权限命令调用计数（v0.1.462）：打开路径面包屑只详记前 5 次调用，避免 2.5 秒
// 轮询把 diag.log 刷爆；崩溃发生在第一次打开时，前 5 次足够定位。
static PERM_CALLS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 进程级 panic 落盘钩子（v0.1.462，lib.rs 的 run() 开头安装）：任何线程的
/// Rust panic 先把位置与消息写进本 diag.log，再链回默认钩子保持原行为。
/// 若「打开翻译助手闪退」源于某处 panic，下次看日志尾部的 panic 行即知断点。
/// 钩子内只做忽略错误的追加写（diag 本身从不 panic），消息截断 200 字。
pub fn install_diag_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_else(|| "?".to_string());
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "(no message)".to_string()
        };
        diag(
            "panic",
            &format!("at={loc} msg={}", msg.chars().take(200).collect::<String>()),
        );
        prev(info);
    }));
}

/// 前端面包屑落盘（v0.1.462）：翻译页挂载、首轮权限返回、快捷键下发结果等
/// 前端节点经此写进 diag.log，与 Rust 侧 perm-open / apply 步骤行拼成完整
/// 的打开路径时间线——再闪退，看日志最后几行就知道死在哪两步之间。
/// 只记节点名，内容清洗为单行并截断。
#[tauri::command]
pub fn translator_diag_note(note: String) {
    let clean: String = note
        .chars()
        .filter(|c| *c != '\n' && *c != '\r')
        .take(120)
        .collect();
    diag("fe-note", &clean);
}

fn diag_perm(ax: bool, screen: bool) {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let cur = (ax, screen);
    let should = {
        let Ok(mut guard) = LAST_PERM_DIAG.lock() else { return };
        let due = match *guard {
            None => true,
            Some((prev, last)) => prev != cur || secs.saturating_sub(last) >= 60,
        };
        if due {
            *guard = Some((cur, secs));
        }
        due
    };
    if should {
        let exe = std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|_| "?".to_string());
        diag(
            "perm-check",
            &format!("ax={ax} screen={screen} exe={exe}"),
        );
    }
}

fn default_pop_mode() -> String {
    "result".to_string()
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PopPayload {
    pub source: String,
    pub translated: String,
    #[serde(default)]
    pub target_lang: String,
    /// 识别出的源语言显示名（小窗语言行展示，如「英语」；v0.1.451 新增）
    #[serde(default)]
    pub source_lang: String,
    pub error: Option<String>,
    pub ops: String,
    /// 小窗模式（v0.1.473）：result = 译文/错误展示；input = 输入翻译窗
    /// （Alt+E 呼出，空原文 + 输入框）。旧载荷缺此字段时按 result 处理。
    #[serde(default = "default_pop_mode")]
    pub mode: String,
    /// 流式进行中标记（v0.1.473）：true 时小窗先行显示原文与已到达的部分
    /// 译文（或「翻译中…」），最终以 streaming=false 的更新收尾。
    #[serde(default)]
    pub streaming: bool,
    /// 已启用服务商摘要 JSON（v0.1.477）：[{key,label,ms?}]，小窗下拉数据源；
    /// 空串 = 宿主未提供（小窗不渲染服务商行），"[]" = 明确零启用（小窗提示态）
    #[serde(default)]
    pub providers_json: String,
    /// 当前翻译引擎的服务商 key（v0.1.477）
    #[serde(default)]
    pub provider_key: String,
    /// 本次翻译真实耗时毫秒（v0.1.477，仅最终载荷带；小窗按钮下方小字展示）
    #[serde(default)]
    pub elapsed_ms: Option<f64>,
    /// 本次实际使用的服务商名（v0.1.477，与 elapsed_ms 成对）
    #[serde(default)]
    pub used_label: String,
    /// 报错原文（v0.1.480）：error 放提炼后的人话标题，原文收进这里，
    /// 小窗错误态里可展开查看，不再整段糊在界面上
    #[serde(default)]
    pub error_detail: String,
    /// 人话建议（v0.1.480）：与 error（标题）分开传，小窗错误态作副文案
    #[serde(default)]
    pub error_hint: String,
    /// 截图 OCR 进行中（v0.1.577）：true 时小窗原文区显示「正在识别截图
    /// 文字…」、译文区等待态；OCR 成功/失败后由后续载荷以 false 覆盖。
    #[serde(default)]
    pub ocr_pending: bool,
}

static POP_PAYLOAD: Mutex<Option<PopPayload>> = Mutex::new(None);

fn emit_to_main(app: &AppHandle, event: &str, payload: serde_json::Value) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.emit(event, payload);
    }
}

fn fullscreen_guard() -> bool {
    let disabled = CONFIG.lock().map(|c| c.disable_fullscreen).unwrap_or(false);
    if !disabled {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        mac::frontmost_app_fullscreen()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

// ---------------- 权限 ----------------

#[derive(Serialize)]
pub struct TranslatorPermissions {
    pub macos: bool,
    pub accessibility: bool,
    #[serde(rename = "screenCapture")]
    pub screen_capture: bool,
}

#[tauri::command]
pub fn translator_permissions() -> TranslatorPermissions {
    permissions_snapshot()
}

/// 权限预检实际执行体：命令本体与 CI 的 macOS FFI 集成测试共用同一份
/// （仿 447 mail_tls_integration 调生产函数的先例），保证被测的就是真机跑的。
#[doc(hidden)]
pub fn permissions_snapshot() -> TranslatorPermissions {
    #[cfg(target_os = "macos")]
    {
        // v0.1.462 打开路径面包屑：本命令全 App 只有翻译页会调（挂载即调），
        // 前 5 次调用逐步落盘（step 行写在每步 FFI 之前——崩在哪一步，日志就
        // 停在哪一步的前一行）。diag 是同步 write 系统调用，进程崩了也留得住。
        let call = PERM_CALLS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let trace = call <= 5;
        if trace {
            diag("perm-open", &format!("call={call} step=ax"));
        }
        let accessibility = mac::ax_trusted();
        if trace {
            diag("perm-open", &format!("call={call} step=screen ax={accessibility}"));
        }
        let screen_capture = mac::screen_ok();
        if trace {
            diag("perm-open", &format!("call={call} step=done screen={screen_capture}"));
        }
        // v0.1.464：453 的两个诊断探针（ax_trusted_opts / screen_names_visible）
        // 已整个摘除。定案证据是 Ethan 实机 diag.log（462 面包屑）：点开翻译页后
        // step=ax（false）、step=screen（false）都正常返回，日志停在
        // 「step=ax-opts」一行后进程即死、无 panic 行——死在紧随其后的
        // ax_trusted_opts()（objc_msgSend 拼 NSMutableDictionary 调
        // AXIsProcessTrustedWithOptions）内部，是 catch_unwind 拦不住的段错误；
        // screen_names_visible 根本没执行到。两个探针只是权限交叉核对、非功能
        // 必需，官方两 API 的读数已由日志证明在真机正常，权限判定只用它们。
        diag_perm(accessibility, screen_capture);
        TranslatorPermissions { macos: true, accessibility, screen_capture }
    }
    #[cfg(not(target_os = "macos"))]
    {
        TranslatorPermissions { macos: false, accessibility: false, screen_capture: false }
    }
}

/// 触发辅助功能系统授权请求（带 prompt 的官方查询：系统会把本应用登记进
/// 「辅助功能」列表并弹窗），返回当前真实状态。
#[tauri::command]
pub fn translator_request_accessibility() -> bool {
    #[cfg(target_os = "macos")]
    {
        // v0.1.465 请求路径面包屑：464 修完检查路径后，实机点「去开启」进程
        // 仍消失过一次；本命令进出成对落盘（同步写），begin 有 end 无即死在
        // 本命令内，end 里的 trusted 是系统当时的真实读数。
        diag("req-ax", "begin");
        let trusted = mac::ax_trusted_with_prompt();
        diag("req-ax", &format!("end trusted={trusted}"));
        trusted
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// 触发录屏系统授权请求，返回当前真实状态。
#[tauri::command]
pub fn translator_request_screen() -> bool {
    #[cfg(target_os = "macos")]
    {
        // v0.1.465：与 req-ax 同口径面包屑（本命令走纯 C 的
        // CGRequestScreenCaptureAccess，465 实机该路径已证明可用）。
        diag("req-screen", "begin");
        let granted = mac::screen_request();
        diag("req-screen", &format!("end granted={granted}"));
        granted
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// 直达 macOS 系统设置对应的隐私面板（应用不能自授权限，只能把用户送到开关面前）。
#[tauri::command]
pub fn translator_open_settings(kind: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let pane = match kind.as_str() {
            "accessibility" => "Privacy_Accessibility",
            _ => "Privacy_ScreenCapture",
        };
        let url = format!("x-apple.systempreferences:com.apple.preference.security?{pane}");
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("打开系统设置失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = kind;
        Err("仅支持 macOS".to_string())
    }
}

// ---------------- FFI 探针（v0.1.462，CI 集成测试专用） ----------------
// tests/translator_ffi_integration.rs 在 macOS runner 上逐个真跑这些预检类
// FFI（进程内调用）：哪个函数有段错误，测试进程就死在哪个测试上。背景：
// translator_permissions 是全 App 只有翻译页会调的命令，而无头 stub 验不到
// 真 FFI——本模块把生产函数拉出来逐个过堂。生产代码不走这里（命令走
// permissions_snapshot 与各命令本体），探针只做同一函数的转发。
// v0.1.464：453 的 ax_trusted_opts / screen_names_visible 两探针已被实机
// diag.log 钉死为闪退元凶并整个删除，本模块随之去掉对应转发。
#[doc(hidden)]
pub mod ffi_probe {
    /// AXIsProcessTrusted
    pub fn ax() -> bool {
        #[cfg(target_os = "macos")]
        {
            super::mac::ax_trusted()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// CGPreflightScreenCaptureAccess
    pub fn screen() -> bool {
        #[cfg(target_os = "macos")]
        {
            super::mac::screen_ok()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// v0.1.465：prompt 选项字典构造+释放（纯 CFDictionaryCreate，无弹窗、
    /// 不调 WithOptions）——旧手拼 msgSend 字典正是这一步在真机段错误
    pub fn ax_prompt_dict() -> bool {
        #[cfg(target_os = "macos")]
        {
            super::mac::ax_prompt_dict_roundtrip()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// v0.1.465：「去开启」走的完整 prompt 请求路径（生产函数本体）。
    /// runner 上调用会把测试进程登记进辅助功能列表并触发系统提示（异步、
    /// 不阻塞调用），测试只断言不崩、返回值可读。
    pub fn ax_prompt() -> bool {
        #[cfg(target_os = "macos")]
        {
            super::mac::ax_trusted_with_prompt()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// CGEventCreate + CGEventGetLocation
    pub fn mouse() -> (f64, f64) {
        #[cfg(target_os = "macos")]
        {
            super::mac::mouse_location()
        }
        #[cfg(not(target_os = "macos"))]
        {
            (0.0, 0.0)
        }
    }

    /// CGDisplayBounds + CGWindowList 前景窗口全屏判定
    pub fn frontmost_fullscreen() -> bool {
        #[cfg(target_os = "macos")]
        {
            super::mac::frontmost_app_fullscreen()
        }
        #[cfg(not(target_os = "macos"))]
        {
            false
        }
    }

    /// v0.1.473：常驻 OCR 子进程的行协议帧编解码往返（生产 ocr_frame_ok /
    /// ocr_frame_err / ocr_read_frame 本体，含多行文本与空文本）——协议错位
    /// 会让父进程等帧等到超时，CI t09 把这组纯函数钉死。
    pub fn ocr_frame_codec_ok() -> bool {
        use std::io::Cursor;
        let cases: [&str; 4] = ["HELLO 12345", "多行\n文本\n三行", "", "带 OK 前缀\nOK 3\nabc"];
        for text in cases {
            let frame = super::ocr_frame_ok(text);
            let mut cur = Cursor::new(frame);
            match super::ocr_read_frame(&mut cur) {
                Ok(Some(Ok(got))) if got == text => {}
                _ => return false,
            }
        }
        let frame = super::ocr_frame_err("识别失败：某\n原因");
        let mut cur = Cursor::new(frame);
        match super::ocr_read_frame(&mut cur) {
            Ok(Some(Err(msg))) if !msg.contains('\n') && msg.contains("识别失败") => {}
            _ => return false,
        }
        // 流结束应回 Ok(None)，不许把 EOF 当错误帧
        let mut empty = Cursor::new(Vec::new());
        matches!(super::ocr_read_frame(&mut empty), Ok(None))
    }

    /// v0.1.473：预热图字节（生产 WARMUP_PNG 本体）——CI t10 把它写盘后走
    /// ocr_png 真跑 Vision，验预热图本身可解码、可识别、不挂死。
    pub fn warmup_png() -> Vec<u8> {
        super::WARMUP_PNG.to_vec()
    }

    /// v0.1.577：OCR 单一总预算纯逻辑（生产 ocr_budget_deadline /
    /// ocr_should_fallback / ocr_timeout_message 本体）——CI t11 钉住：
    /// 总预算一个数、只有快速失败且剩余够时才回退、超时文案带真实秒数。
    /// 预算逻辑错位会让常驻超时后再叠加一次性等待（Ethan 录屏约 60 秒）。
    pub fn ocr_budget_logic_ok() -> bool {
        use std::time::Duration;
        let start = std::time::Instant::now();
        let deadline = super::ocr_budget_deadline(start);
        deadline.duration_since(start) == super::OCR_TOTAL_BUDGET
            && super::ocr_should_fallback(super::OcrFailKind::Fast, Duration::from_secs(3))
            && !super::ocr_should_fallback(super::OcrFailKind::Timeout, Duration::from_secs(3))
            && !super::ocr_should_fallback(super::OcrFailKind::Frame, Duration::from_secs(3))
            && !super::ocr_should_fallback(super::OcrFailKind::Fast, Duration::from_secs(1))
            && super::ocr_timeout_message(Duration::from_secs(20), "常驻识别进程响应超时").contains("20 秒")
            && super::ocr_timeout_message(Duration::from_millis(3500), "一次性识别进程未返回").contains("3 秒")
    }

    /// v0.1.578：OCR 快慢双档阶梯 + 会话取消纯逻辑（生产 ocr_tier_ladder /
    /// ocr_tier_deadline / ocr_parse_request / ocr_warm_request_line /
    /// shot_session_cancelled 本体）——CI t12 钉住：Accurate 短缰绳 6 秒、
    /// 记着 Fast 就直走 Fast、协议前缀往返、取消标记只认同号会话。
    pub fn ocr_tier_logic_ok() -> bool {
        use std::time::Duration;
        let start = std::time::Instant::now();
        let total = super::ocr_budget_deadline(start);
        let acc_deadline = super::ocr_tier_deadline(super::OcrTier::Accurate, start, total);
        let fast_deadline = super::ocr_tier_deadline(super::OcrTier::Fast, start, total);
        let line_fast = super::ocr_warm_request_line("/tmp/a.png", super::OcrTier::Fast);
        let (t1, p1) = super::ocr_parse_request(&line_fast);
        let line_acc = super::ocr_warm_request_line("/tmp/a.png", super::OcrTier::Accurate);
        let (t2, p2) = super::ocr_parse_request(&line_acc);
        let (t3, p3) = super::ocr_parse_request(super::ocr_warmup_token(super::OcrTier::Fast));
        super::OCR_TOTAL_BUDGET == Duration::from_secs(25)
            && acc_deadline.duration_since(start) == super::OCR_ACCURATE_LEASH
            && fast_deadline == total
            && super::ocr_tier_ladder(super::OcrTier::Accurate) == [super::OcrTier::Accurate, super::OcrTier::Fast]
            && super::ocr_tier_ladder(super::OcrTier::Fast) == [super::OcrTier::Fast]
            && super::ocr_tier_from_str("fast") == super::OcrTier::Fast
            && super::ocr_tier_from_str("accurate") == super::OcrTier::Accurate
            && super::ocr_tier_from_str("") == super::OcrTier::Accurate
            && super::OcrTier::Accurate.level() == 0 && super::OcrTier::Fast.level() == 1
            && super::OcrTier::Accurate.language_correction() && !super::OcrTier::Fast.language_correction()
            && t1 == super::OcrTier::Fast && p1 == "/tmp/a.png"
            && t2 == super::OcrTier::Accurate && p2 == "/tmp/a.png"
            && t3 == super::OcrTier::Fast && p3 == super::OCR_WARMUP_TOKEN
            && !super::shot_session_cancelled(0)
    }

    /// v0.1.468：Vision OCR 核心入口——与 --acm-ocr 子进程（run_ocr_cli）走的
    /// 是同一个生产函数（mac::vision_ocr_path），CI 集成测试 t08 用它对已知
    /// 文字 PNG 真跑 OCR，子进程与测试共用一份实现，不许测试里另写一份。
    pub fn ocr_png(path: &std::path::Path) -> Result<String, String> {
        #[cfg(target_os = "macos")]
        {
            super::mac::vision_ocr_path(path)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Err("OCR 仅支持 macOS".to_string())
        }
    }
}

// ---------------- 全局快捷键 ----------------

/// 前端下发翻译助手快捷键配置：只注销/重注册本模块自己管的那批，
/// 不碰 App 壳的 AI/迷你窗快捷键（shortcuts_apply 同理只管它自己的）。
#[tauri::command]
pub fn translator_shortcuts_apply(
    app: AppHandle,
    selection: Option<String>,
    screenshot: Option<String>,
    input: Option<String>,
    disable_fullscreen: bool,
    double_click: bool,
) -> Result<(), String> {
    // v0.1.462 打开路径面包屑：本命令在启动（宿主）与打开翻译页（300ms 后）
    // 都会被调，begin/end 成对出现才算走完；缺 end 即死在本命令内部。
    diag(
        "apply-begin",
        &format!(
            "sel={} shot={} input={} dc={double_click}",
            selection.is_some(),
            screenshot.is_some(),
            input.is_some()
        ),
    );
    if let Ok(mut c) = CONFIG.lock() {
        c.disable_fullscreen = disable_fullscreen;
    }
    #[cfg(target_os = "macos")]
    {
        mac::set_double_click_enabled(double_click && selection.is_some());
        if double_click && selection.is_some() {
            mac::ensure_double_click_thread(app.clone());
        }
    }

    let gs = app.global_shortcut();
    if let Ok(mut store) = TRANSLATOR_SHORTCUTS.lock() {
        for sc in store.drain(..) {
            let _ = gs.unregister(sc);
        }
    }
    diag("apply-step", "unregistered-old");
    let mut registered: Vec<Shortcut> = Vec::new();
    let mut screenshot_registered = false;
    let mut register = |raw: &Option<String>, kind: &'static str| -> Result<(), String> {
        let Some(v) = raw else { return Ok(()) };
        if v.trim().is_empty() {
            return Ok(());
        }
        // 不拼上游解析原文：muda 的英文报错含仓库链接，不给用户看（451 实机教训）
        let sc: Shortcut = v.parse().map_err(|_| {
            diag("shortcut-parse-fail", &format!("kind={kind} value={v}"));
            format!("「{v}」不是有效的快捷键组合，请重新录入")
        })?;
        let h = app.clone();
        let hv = v.clone();
        gs.on_shortcut(sc, move |_app, _s, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            diag("hotkey-fired", &format!("kind={kind} value={hv}"));
            if fullscreen_guard() {
                diag("hotkey-blocked", "fullscreen-guard");
                return;
            }
            match kind {
                "selection" => emit_to_main(&h, "translator-hotkey", serde_json::json!({ "action": "selection" })),
                // v0.1.473：旧实现在这里先 show_main_window 把主窗口拽到工坊页
                // 再发事件——用户在其他应用里按 Alt+E 时，主窗口在后台静默
                // 切页、屏幕上毫无动静（实机日志 hotkey-fired 后零后续），且
                // 全链路无一条面包屑。改为与 selection 同构：只发事件，宿主
                // 收到后 invoke translator_show_input 开真正的置顶输入小窗
                // （input-show 落盘），失败走错误小窗，绝不静默。
                "input" => emit_to_main(&h, "translator-hotkey", serde_json::json!({ "action": "input" })),
                _ => {
                    if let Err(e) = start_capture(&h) {
                        let (mx, my) = current_mouse(&h);
                        emit_to_main(&h, "translator-error", serde_json::json!({ "message": e, "x": mx, "y": my }));
                    }
                }
            }
        })
        .map_err(|_| {
            diag("shortcut-register-fail", &format!("kind={kind} value={v}"));
            format!("快捷键「{v}」注册失败，可能已被其他应用占用，换个组合试试")
        })?;
        diag("shortcut-registered", &format!("kind={kind} value={v}"));
        if kind == "screenshot" {
            screenshot_registered = true;
        }
        registered.push(sc);
        Ok(())
    };
    let r = (|| {
        register(&selection, "selection")?;
        register(&screenshot, "screenshot")?;
        register(&input, "input")?;
        Ok::<(), String>(())
    })();
    if let Ok(mut store) = TRANSLATOR_SHORTCUTS.lock() {
        *store = registered;
    }
    diag("apply-end", if r.is_ok() { "ok" } else { "err" });
    // v0.1.577：截图热键注册成功即预热常驻 OCR，不再等用户按下截图热键才
    // 冷启动引擎——应用启动/设置变更后到第一次截图之间有足够时间把 Vision
    // 冷加载跑完。预热走后台线程且真请求可抢占（见 ocr_warm_request），
    // 不会把注册命令或后续真请求堵住。
    if r.is_ok() && screenshot_registered {
        ocr_warmup_async();
    }
    r
}

fn current_mouse(_app: &AppHandle) -> (f64, f64) {
    #[cfg(target_os = "macos")]
    {
        mac::mouse_location()
    }
    #[cfg(not(target_os = "macos"))]
    {
        (0.0, 0.0)
    }
}

// ---------------- 取词（模拟复制） ----------------

#[derive(Serialize)]
pub struct SelectionOutcome {
    pub text: Option<String>,
    pub error: Option<String>,
    pub x: f64,
    pub y: f64,
}

/// 模拟 Cmd+C 取当前选中文本：剪贴板先写入哨兵串，按下复制后轮询剪贴板变化，
/// 取不到就恢复原剪贴板并明确报错——不假装成功（见 core/translator.ts 的宿主处理）。
#[tauri::command]
pub fn translator_get_selection() -> SelectionOutcome {
    #[cfg(target_os = "macos")]
    {
        let (x, y) = mac::mouse_location();
        if !mac::ax_trusted() {
            return SelectionOutcome {
                text: None,
                error: Some("缺少辅助功能权限：到「翻译助手 → 设置 → 权限管理」点「去开启」，在系统设置里给 AI 魔方打勾后重试".to_string()),
                x,
                y,
            };
        }
        match mac::grab_selection() {
            Ok(text) => {
                diag("selection-ok", &format!("chars={}", text.chars().count()));
                SelectionOutcome { text: Some(text), error: None, x, y }
            }
            Err(e) => {
                diag("selection-fail", &e);
                SelectionOutcome { text: None, error: Some(e), x, y }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        SelectionOutcome {
            text: None,
            error: Some("划词翻译仅支持 macOS 桌面端".to_string()),
            x: 0.0,
            y: 0.0,
        }
    }
}

// ---------------- 剪贴板与粘贴（替换） ----------------

#[tauri::command]
pub fn translator_clipboard_write(text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        mac::clipboard_write(&text)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Err("仅支持 macOS".to_string())
    }
}

/// 读剪贴板（小窗「粘贴并翻译」用）。
#[tauri::command]
pub fn translator_clipboard_read() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        mac::clipboard_read_pub().ok_or_else(|| "读取剪贴板失败".to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("仅支持 macOS".to_string())
    }
}

/// 替换原文：先收起小窗让焦点回到原应用，再写剪贴板并模拟 Cmd+V 粘贴译文。
#[tauri::command]
pub fn translator_paste_text(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if let Some(w) = app.get_webview_window(POP_LABEL) {
            let _ = w.hide();
        }
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(160));
            if mac::clipboard_write(&text).is_ok() {
                mac::send_cmd_v();
            }
        });
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text);
        Err("仅支持 macOS".to_string())
    }
}

// ---------------- Agent 桌面型自动送达（v0.1.509） ----------------
// 状态机（轮询/超时/文案）在前端 core/agentDelivery.ts；这里只提供平台原语：
// 权限查询、窗口快照、激活前台、原子粘贴（验前台→写剪贴板→⌘V→可选回车）。

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAppProbe {
    pub running: bool,
    pub has_window: bool,
    pub is_frontmost: bool,
    pub frontmost_name: String,
    pub frontmost_bundle_id: String,
    pub bundle_id: String,
    pub pid: i32,
}

#[tauri::command]
pub fn agent_ax_trusted() -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::ax_trusted()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

#[tauri::command]
pub fn agent_app_probe(app_names: Vec<String>, bundle_ids: Vec<String>) -> AgentAppProbe {
    #[cfg(target_os = "macos")]
    {
        let p = mac::probe_target_app(&app_names, &bundle_ids);
        AgentAppProbe {
            running: p.running,
            has_window: p.has_window,
            is_frontmost: p.is_frontmost,
            frontmost_name: p.frontmost_name,
            frontmost_bundle_id: p.frontmost_bundle_id,
            bundle_id: p.bundle_id,
            pid: p.pid,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_names, bundle_ids);
        AgentAppProbe {
            running: false, has_window: false, is_frontmost: false,
            frontmost_name: String::new(), frontmost_bundle_id: String::new(),
            bundle_id: String::new(), pid: 0,
        }
    }
}

#[tauri::command]
pub fn agent_activate_app(app_names: Vec<String>, bundle_ids: Vec<String>) -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::activate_target_app(&app_names, &bundle_ids)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_names, bundle_ids);
        false
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPasteOutcome {
    /// pasted | sent | mismatch | no-input | no-permission | clipboard-failed | unsupported
    pub status: String,
    pub frontmost_name: String,
}

#[tauri::command]
pub fn agent_paste_deliver(app_names: Vec<String>, bundle_ids: Vec<String>, text: String, auto_send: bool) -> AgentPasteOutcome {
    #[cfg(target_os = "macos")]
    {
        match mac::paste_deliver(&app_names, &bundle_ids, &text, auto_send) {
            mac::PasteOutcome::Pasted => AgentPasteOutcome { status: "pasted".into(), frontmost_name: String::new() },
            mac::PasteOutcome::Sent => AgentPasteOutcome { status: "sent".into(), frontmost_name: String::new() },
            mac::PasteOutcome::Mismatch(name) => AgentPasteOutcome { status: "mismatch".into(), frontmost_name: name },
            mac::PasteOutcome::NoInput => AgentPasteOutcome { status: "no-input".into(), frontmost_name: String::new() },
            mac::PasteOutcome::NoPermission => AgentPasteOutcome { status: "no-permission".into(), frontmost_name: String::new() },
            mac::PasteOutcome::ClipboardFailed => AgentPasteOutcome { status: "clipboard-failed".into(), frontmost_name: String::new() },
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_names, bundle_ids, text, auto_send);
        AgentPasteOutcome { status: "unsupported".into(), frontmost_name: String::new() }
    }
}

// ---------------- 译文小窗 ----------------

// ---------------- 小窗几何记忆（v0.1.477） ----------------
// 用户拖过的位置与拉过的尺寸仅本机存 ~/.ai-credit-manager/translator/
// pop-geom.json（逻辑点）。前端监听窗口 moved/resized 后经
// translator_pop_geom_save 回报；Rust 建窗时按记忆尺寸、定位时优先用
// 记忆位置（position_pop 仍负责夹回可见区），从未拖过则保持鼠标旁定位。

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PopGeom {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    user_moved: bool,
}

fn pop_geom_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager").join("translator").join("pop-geom.json"))
}

fn load_pop_geom() -> Option<PopGeom> {
    let path = pop_geom_path()?;
    let text = std::fs::read_to_string(path).ok()?;
    let g: PopGeom = serde_json::from_str(&text).ok()?;
    if !g.x.is_finite() || !g.y.is_finite() || !g.w.is_finite() || !g.h.is_finite() {
        return None;
    }
    Some(g)
}

fn store_pop_geom(g: &PopGeom) {
    let Some(path) = pop_geom_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string(g) {
        let _ = std::fs::write(path, text);
    }
}

/// 小窗几何回报（v0.1.477）：前端在窗口被拖动/缩放后调用（逻辑点）。
/// moved=true（拖动）才把 user_moved 置真——之后打开优先回记忆位置；
/// 只缩放（moved=false）只更新尺寸，不把偶然位置钉成记忆位置。
#[tauri::command]
pub fn translator_pop_geom_save(x: f64, y: f64, w: f64, h: f64, moved: bool) {
    if !x.is_finite() || !y.is_finite() || !w.is_finite() || !h.is_finite() {
        return;
    }
    let prev_moved = load_pop_geom().map(|g| g.user_moved).unwrap_or(false);
    let g = PopGeom {
        x,
        y,
        w: w.clamp(360.0, 4000.0),
        h: h.clamp(300.0, 4000.0),
        user_moved: prev_moved || moved,
    };
    store_pop_geom(&g);
    diag("pop-geom-save", &format!("at={x:.0},{y:.0} size={:.0}x{:.0} moved={moved}", g.w, g.h));
}

fn ensure_pop_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(POP_LABEL) {
        return Ok(w);
    }
    // v0.1.477：可缩放；初始尺寸用记忆值（无记忆时 600×380，够左右对照展开）
    let (init_w, init_h) = load_pop_geom()
        .map(|g| (g.w.clamp(360.0, 4000.0), g.h.clamp(300.0, 4000.0)))
        .unwrap_or((600.0, 380.0));
    let w = WebviewWindowBuilder::new(app, POP_LABEL, WebviewUrl::App("index.html#/translator-pop".into()))
        .title("翻译")
        .inner_size(init_w, init_h)
        .min_inner_size(360.0, 300.0)
        .resizable(true)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("创建翻译小窗失败：{e}"))?;
    let wc = w.clone();
    w.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = wc.hide();
        }
    });
    Ok(w)
}

/// 小窗定位：x/y 是逻辑点（鼠标位置 + 前端已加的偏移），换算成物理像素并夹在屏幕内。
/// v0.1.477：用户拖过窗口（pop-geom 的 user_moved）时优先用记忆位置打开，
/// 同样夹回主屏可见区（记忆位置落在屏幕外时纠偏）；从未拖过保持鼠标旁定位。
fn position_pop(w: &WebviewWindow, x: f64, y: f64) {
    let (x, y) = match load_pop_geom() {
        Some(g) if g.user_moved => (g.x, g.y),
        _ => (x, y),
    };
    if let Ok(Some(monitor)) = w.primary_monitor() {
        let scale = monitor.scale_factor();
        let mon_w = monitor.size().width as i32;
        let mon_h = monitor.size().height as i32;
        let win_w = w.outer_size().map(|s| s.width as i32).unwrap_or((400.0 * scale) as i32);
        let win_h = w.outer_size().map(|s| s.height as i32).unwrap_or((300.0 * scale) as i32);
        let edge = (6.0 * scale) as i32;
        let mut px = (x * scale) as i32;
        let mut py = (y * scale) as i32;
        if px + win_w > mon_w - edge {
            px = mon_w - win_w - edge;
        }
        if py + win_h > mon_h - edge {
            py = mon_h - win_h - edge;
        }
        let _ = w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(px.max(edge), py.max(edge))));
    }
}

fn store_pop_payload(payload: &PopPayload) {
    if let Ok(mut g) = POP_PAYLOAD.lock() {
        *g = Some(payload.clone());
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn translator_show_pop(
    app: AppHandle,
    source: String,
    translated: String,
    target_lang: String,
    source_lang: Option<String>,
    error: Option<String>,
    ops: String,
    x: f64,
    y: f64,
    mode: Option<String>,
    streaming: Option<bool>,
    providers_json: Option<String>,
    provider_key: Option<String>,
    elapsed_ms: Option<f64>,
    used_label: Option<String>,
    error_detail: Option<String>,
    error_hint: Option<String>,
    ocr_pending: Option<bool>,
) -> Result<(), String> {
    let payload = PopPayload {
        source,
        translated,
        target_lang,
        source_lang: source_lang.unwrap_or_default(),
        error,
        ops,
        mode: mode.unwrap_or_else(default_pop_mode),
        streaming: streaming.unwrap_or(false),
        providers_json: providers_json.unwrap_or_default(),
        provider_key: provider_key.unwrap_or_default(),
        elapsed_ms,
        used_label: used_label.unwrap_or_default(),
        error_detail: error_detail.unwrap_or_default(),
        error_hint: error_hint.unwrap_or_default(),
        ocr_pending: ocr_pending.unwrap_or(false),
    };
    store_pop_payload(&payload);
    let w = ensure_pop_window(&app)?;
    position_pop(&w, x, y);
    // v0.1.578：先 emit 数据再 show——旧顺序 show 后才 emit，识别中小窗
    // 首帧会闪过上一会话的旧错误文案（录屏实证）。先发数据，小窗显形时
    // 已是新载荷。
    let _ = w.emit("translator-pop-data", payload.clone());
    // v0.1.480：只 show 不 set_focus——show 只 orderFront（小窗自身出现、
    // 不激活应用），set_focus 会 activateIgnoringOtherApps 把主窗一起抬
    // 前台（见 start_capture 的同款修复）。输入小窗需要打字、保留聚焦，
    // 在 translator_show_input 里单独处理。
    let _ = w.show();
    // v0.1.465 流水线面包屑：小窗已 show（错误与结果都记）——实机「松手后
    // 小窗不出现」时，日志有 pop-show 就是窗口层问题，没有就是死在更前面。
    diag("pop-show", &format!(
        "kind={} src-chars={} dst-chars={} at={x:.0},{y:.0}",
        if payload.error.is_some() { "error" } else if payload.ocr_pending { "ocr-pending" } else if payload.mode == "input" { "input" } else { "result" },
        payload.source.chars().count(),
        payload.translated.chars().count(),
    ));
    Ok(())
}

/// 流式更新（v0.1.473）：只换载荷并通知小窗重渲染，不动窗口位置/显隐/焦点
/// （show_pop 每帧调会反复抢焦点）。截图/划词先以 streaming=true 的
/// show_pop 把窗口与原文亮出来，译文增量与最终结果都走这里。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn translator_update_pop(
    app: AppHandle,
    source: String,
    translated: String,
    target_lang: String,
    source_lang: Option<String>,
    error: Option<String>,
    ops: String,
    streaming: Option<bool>,
    providers_json: Option<String>,
    provider_key: Option<String>,
    elapsed_ms: Option<f64>,
    used_label: Option<String>,
    error_detail: Option<String>,
    error_hint: Option<String>,
    ocr_pending: Option<bool>,
) -> Result<(), String> {
    let payload = PopPayload {
        source,
        translated,
        target_lang,
        source_lang: source_lang.unwrap_or_default(),
        error,
        ops,
        mode: default_pop_mode(),
        streaming: streaming.unwrap_or(false),
        providers_json: providers_json.unwrap_or_default(),
        provider_key: provider_key.unwrap_or_default(),
        elapsed_ms,
        used_label: used_label.unwrap_or_default(),
        error_detail: error_detail.unwrap_or_default(),
        error_hint: error_hint.unwrap_or_default(),
        ocr_pending: ocr_pending.unwrap_or(false),
    };
    store_pop_payload(&payload);
    if let Some(w) = app.get_webview_window(POP_LABEL) {
        let _ = w.emit("translator-pop-data", payload);
    }
    Ok(())
}

/// 打开输入翻译小窗（v0.1.473）：与译文小窗同一个窗口、同一置顶层级
/// （ensure_pop_window 建窗时 always_on_top + skip_taskbar），定位在鼠标
/// 旁（+ 前端下发的偏移），show 后 set_focus 让输入框能直接打字。
/// 返回最终逻辑坐标（宿主据此在同位置回填译文结果）。失败返回 Err，
/// 宿主转错误小窗——Alt+E 的终点必须是可见窗口或可见报错，不许静默。
#[tauri::command]
pub fn translator_show_input(
    app: AppHandle,
    offset_x: f64,
    offset_y: f64,
    providers_json: Option<String>,
    provider_key: Option<String>,
) -> Result<(f64, f64), String> {
    let (mx, my) = current_mouse(&app);
    let x = mx + offset_x;
    let y = my + offset_y;
    let payload = PopPayload {
        source: String::new(),
        translated: String::new(),
        target_lang: String::new(),
        source_lang: String::new(),
        error: None,
        ops: "both".to_string(),
        mode: "input".to_string(),
        streaming: false,
        providers_json: providers_json.unwrap_or_default(),
        provider_key: provider_key.unwrap_or_default(),
        elapsed_ms: None,
        used_label: String::new(),
        error_detail: String::new(),
        error_hint: String::new(),
        ocr_pending: false,
    };
    store_pop_payload(&payload);
    let w = ensure_pop_window(&app)?;
    position_pop(&w, x, y);
    let _ = w.show();
    let _ = w.set_focus();
    diag("input-show", &format!("at={x:.0},{y:.0}"));
    let _ = w.emit("translator-pop-data", payload);
    Ok((x, y))
}

#[tauri::command]
pub fn translator_pop_payload() -> Option<PopPayload> {
    POP_PAYLOAD.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
pub fn translator_hide_pop(app: AppHandle) {
    // v0.1.473：与 pop-show / input-show 成对落盘，三模式窗口生命周期可审计
    diag("pop-hide", "");
    // v0.1.578 关闭即取消本截图会话：标记取消号 + 通知宿主，迟到的 OCR
    // 结果/错误与翻译结果都不许再把小窗弹回来；OCR 还在跑时顺手杀常驻
    // 进程让 capture 线程尽快收尾（它会查取消标记丢弃结果）。
    let session = capture_session_now();
    SHOT_CANCELLED_SESSION.store(session, std::sync::atomic::Ordering::SeqCst);
    diag("pop-dismissed", &format!("n={session}"));
    if OCR_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
        if let Ok(mut guard) = WARM_OCR.lock() {
            warm_kill(&mut guard);
        }
        diag("ocr-cancel-kill", &format!("n={session}"));
    }
    emit_to_main(&app, "translator-pop-closed", serde_json::json!({ "session": session }));
    if let Some(w) = app.get_webview_window(POP_LABEL) {
        let _ = w.hide();
    }
}

/// 小窗置顶开关（小窗图钉按钮）。
#[tauri::command]
pub fn translator_pop_set_on_top(app: AppHandle, on: bool) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(POP_LABEL) {
        w.set_always_on_top(on).map_err(|e| format!("设置小窗置顶失败：{e}"))?;
    }
    Ok(())
}

// ---------------- 截图框选 + OCR ----------------

/// 框选会话编号（v0.1.465）：每次 start_capture 自增，capture-start /
/// capture-cancel / capture-end 三行同号成对——实机「第二次 Esc 退不出」
/// 时看日志即知卡在第几会话、取消有没有到 Rust。
static CAPTURE_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 单会话约束状态（v0.1.465）：SESSION_ACTIVE = 框选层会话进行中（start 置
/// 位、cancel/finish 入口清位）；OCR_RUNNING + OCR_SINCE = 上一会话的 OCR
/// 子进程还在跑（finish 线程置位、线程结束清位）。两者任一成立时热键不开
/// 新会话（见 start_capture）。
static CAPTURE_SESSION_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static OCR_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static OCR_SINCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 已被用户关闭取消的截图会话号（v0.1.578）：translator_hide_pop 写入当前
/// 会话号，capture 线程 emit 结果前查它——已取消只落 diag 不发事件，小窗
/// 不再在关闭后自己弹回来（Ethan 实证：关识别中小窗后 OCR 失败又弹错误窗）。
/// 新截图会话号递增，旧取消标记不影响新会话。
static SHOT_CANCELLED_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn shot_session_cancelled(session: u64) -> bool {
    session != 0 && SHOT_CANCELLED_SESSION.load(std::sync::atomic::Ordering::SeqCst) == session
}

fn capture_session_now() -> u64 {
    CAPTURE_SESSION.load(std::sync::atomic::Ordering::SeqCst)
}

fn ensure_capture_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(CAPTURE_LABEL) {
        return Ok(w);
    }
    let w = WebviewWindowBuilder::new(app, CAPTURE_LABEL, WebviewUrl::App("index.html#/translator-capture".into()))
        .title("截图翻译")
        .inner_size(1200.0, 800.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        // v0.1.480：首击即响应——应用未激活时用户在框选层按下鼠标就要能
        // 直接开始拖框，不先被「激活应用」吞掉一击
        .accept_first_mouse(true)
        .visible(false)
        .build()
        .map_err(|e| format!("创建截图框选层失败：{e}"))?;
    let wc = w.clone();
    w.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = wc.hide();
        }
    });
    Ok(w)
}

fn start_capture(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if !mac::screen_ok() {
            diag("capture-blocked", "screen-permission-missing");
            // 先触发系统授权请求（应用会被登记进录屏列表），再把用户直达设置面板
            let _ = mac::screen_request();
            let _ = translator_open_settings("screen".to_string());
            return Err("需要录屏权限：已为你打开系统设置，在「录屏与系统录音」里给 AI 魔方打勾后重试".to_string());
        }
    }
    // v0.1.465 单会话约束：同一时刻只许一个捕获会话——框选层开着、或上一
    // 会话的 OCR 还在跑时，热键一律忽略并落 capture-busy（464 实机日志：
    // 首会话 OCR 25 秒未回期间热键又连开两次框选层，会话叠死、第二次起
    // Esc 失效）。忙标志残留（框选层已不可见、OCR 标记超过 45 秒未清）
    // 则自愈放行，不许把截图翻译永久锁死。
    {
        use std::sync::atomic::Ordering::SeqCst;
        let ocr_running = OCR_RUNNING.load(SeqCst);
        let ocr_stale = ocr_running && unix_secs().saturating_sub(OCR_SINCE.load(SeqCst)) > 45;
        if ocr_stale {
            OCR_RUNNING.store(false, SeqCst);
            diag("capture-busy", "ocr-stale-cleared");
        }
        let overlay_visible = app
            .get_webview_window(CAPTURE_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if overlay_visible || (ocr_running && !ocr_stale) {
            diag("capture-busy", &format!("n={} ignored", capture_session_now()));
            return Ok(());
        }
        if CAPTURE_SESSION_ACTIVE.swap(true, SeqCst) {
            diag("capture-busy", "stale-flag-cleared");
        }
    }
    // v0.1.473 预热：热键按下、框选层刚打开时就把常驻 OCR 子进程拉起来并
    // 让它先跑一次预热识别——用户拖框选的那几秒正好把进程启动与 Vision
    // 引擎冷加载（实机冷态 perform 曾跑 27 秒）藏掉，松手时直接喂真图。
    ocr_warmup_async();
    let session = CAPTURE_SESSION.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    diag("capture-start", &format!("n={session}"));
    let w = match ensure_capture_window(app) {
        Ok(w) => w,
        Err(e) => {
            CAPTURE_SESSION_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
            return Err(e);
        }
    };
    // 铺满主显示器（逻辑点坐标，与前端 clientX/Y 同系）
    if let Ok(Some(monitor)) = w.primary_monitor() {
        let scale = monitor.scale_factor();
        let lw = monitor.size().width as f64 / scale;
        let lh = monitor.size().height as f64 / scale;
        let _ = w.set_size(tauri::Size::Logical(tauri::LogicalSize::new(lw, lh)));
        let _ = w.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(0.0, 0.0)));
    }
    // v0.1.480 主窗前台修复：这里曾在 show 后调 set_focus——tao 0.37.2 的
    // macOS set_focus 除了 makeKeyAndOrderFront 还会 activateIgnoringOtherApps
    // (YES)，把整个应用激活、连带把可见的主窗口抬到前台盖住用户正在用的
    // 应用（477 实机录屏：截图翻译一触发主窗就扑出来、菜单栏也跟着切换）。
    // show() 本身只 makeKeyAndOrderFront：框选层照样成为本应用的 key 窗口
    // （Esc/鼠标事件不受影响）、以置顶层级盖住屏幕，但不激活应用、主窗不
    // 动。面包屑记一笔当时主窗是否可见，真机复验时与录屏对照。
    let main_visible = app
        .get_webview_window("main")
        .and_then(|m| m.is_visible().ok())
        .unwrap_or(false);
    diag("capture-main-state", &format!("main-visible={main_visible}"));
    let _ = w.show();
    // v0.1.465：框选层窗口是复用的（ensure 只建一次），前端组件跨会话不卸载、
    // 其 doneRef 在首会话结束后永不复位——465 实机第二次框选时 Esc 与松手
    // finish 全被 doneRef 早退吞掉、框选层关不掉只能杀进程。这里每会话发
    // begin 事件，前端据此复位全部会话状态并重启兜底自关计时。
    let _ = w.emit("translator-capture-begin", serde_json::json!({ "session": session }));
    diag("capture-shown", &format!("overlay-visible n={session}"));
    Ok(())
}

#[tauri::command]
pub fn translator_start_capture(app: AppHandle) -> Result<(), String> {
    start_capture(&app)
}

#[tauri::command]
pub fn translator_capture_cancel(app: AppHandle) {
    // v0.1.465 会话面包屑：与 capture-start 同号即取消命令真到了 Rust
    diag("capture-cancel", &format!("n={}", capture_session_now()));
    CAPTURE_SESSION_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(CAPTURE_LABEL) {
        let _ = w.hide();
    }
}

/// 框选完成：收起框选层 → screencapture 截取选区（逻辑点）→ 子进程 Vision OCR →
/// 结果以 translator-shot-text 事件发给主窗口宿主继续翻译；失败发 translator-error。
///
/// v0.1.451：OCR 不再在主进程里跑。440 的 Vision FFI（libobjc msgSend 直调）实机
/// 在松手后把整个 App 带崩（段错误 catch_unwind 也拦不住）。现在截图仍在本进程
/// （screencapture 本身是外部命令），OCR 改为以当前 exe 的 --acm-ocr 隐藏模式
/// 自启子进程执行：子进程崩了只回一个非零退出码，主 App 弹「识别失败」小窗、
/// 不受影响。整段再套 catch_unwind，普通 panic 也只变错误提示。
#[tauri::command]
pub fn translator_capture_finish(app: AppHandle, x: f64, y: f64, w: f64, h: f64) {
    // v0.1.465 会话面包屑：松手 finish 真到了 Rust 才会有这行；会话到此结束、
    // 接力的是 OCR 进行中标记（线程结束清位），期间热键仍被单会话约束拦下
    let session = capture_session_now();
    diag("capture-end", &format!("n={session}"));
    CAPTURE_SESSION_ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
    OCR_RUNNING.store(true, std::sync::atomic::Ordering::SeqCst);
    OCR_SINCE.store(unix_secs(), std::sync::atomic::Ordering::SeqCst);
    if let Some(win) = app.get_webview_window(CAPTURE_LABEL) {
        let _ = win.hide();
    }
    let cx = x + w / 2.0;
    let bottom = y + h;
    diag("capture-finish", &format!("rect={x:.0},{y:.0} {w:.0}x{h:.0}"));
    // v0.1.577：松手收起框选层后立刻发 pending 事件——宿主据此先弹识别中
    // 小窗。473 的「弹窗先行」只覆盖翻译段，OCR 慢时用户松手后曾长时间
    // 无任何反馈（Ethan 录屏）；截图/OCR 后续成功或失败都在同窗覆盖。
    diag("pop-pending", &format!("at={cx:.0},{bottom:.0}"));
    emit_to_main(&app, "translator-shot-pending", serde_json::json!({ "x": cx, "y": bottom, "session": session }));
    std::thread::spawn(move || {
        let app2 = app.clone();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<String, String> {
            #[cfg(target_os = "macos")]
            let out = {
                // v0.1.473 分段计时：截图段（screencapture 外部命令）与 OCR 段
                // 分开落盘，与前端 translate / pop 段拼成全链路耗时
                let t_cap = std::time::Instant::now();
                let png = mac::capture_shot(x, y, w, h)?;
                diag("timing-capture", &format!("ms={}", t_cap.elapsed().as_millis()));
                // v0.1.465 流水线面包屑：截图落盘与 OCR 启动分开记——「松手后
                // 没下文」时看缺哪一行就知道死在截图还是识别
                let bytes = std::fs::metadata(&png).map(|m| m.len()).unwrap_or(0);
                diag("capture-done", &format!("png-bytes={bytes}"));
                diag("ocr-start", "subprocess");
                let t_ocr = std::time::Instant::now();
                let text = ocr_via_subprocess(&png, session);
                diag("timing-ocr", &format!("ms={} ok={}", t_ocr.elapsed().as_millis(), text.is_ok()));
                let _ = std::fs::remove_file(&png);
                text
            };
            #[cfg(not(target_os = "macos"))]
            let out = Err("截图翻译仅支持 macOS 桌面端".to_string());
            out
        }));
        // v0.1.578：用户已关闭小窗的会话，迟到结果/错误一律丢弃不发事件
        if shot_session_cancelled(session) {
            diag("pop-dismissed-drop", &format!("n={session}"));
        } else {
            match result {
                Ok(Ok(text)) if !text.trim().is_empty() => {
                    diag("ocr-ok", &format!("chars={}", text.chars().count()));
                    emit_to_main(&app2, "translator-shot-text", serde_json::json!({ "text": text, "x": cx, "y": bottom, "session": session }));
                }
                Ok(Ok(_)) => {
                    diag("ocr-empty", "no-text");
                    emit_to_main(&app2, "translator-error", serde_json::json!({
                        "message": "框选区域里没有识别到文字，换个区域试试", "x": cx, "y": bottom, "session": session
                    }));
                }
                Ok(Err(e)) => {
                    diag("ocr-fail", &e);
                    emit_to_main(&app2, "translator-error", serde_json::json!({ "message": e, "x": cx, "y": bottom, "session": session }));
                }
                Err(_) => {
                    diag("ocr-fail", "panic-caught");
                    emit_to_main(&app2, "translator-error", serde_json::json!({
                        "message": "截图识别出了问题（内部错误已拦下），再试一次；反复出现请把诊断日志发给开发者", "x": cx, "y": bottom, "session": session
                    }));
                }
            }
        }
        // v0.1.465：OCR 接力结束，清进行中标记（单会话约束据此放行新会话）
        OCR_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
        OCR_SINCE.store(0, std::sync::atomic::Ordering::SeqCst);
    });
}

// ---------------- OCR 常驻预热子进程（v0.1.473） ----------------
// 背景（实机 diag 分段）：468 修好卡死后，OCR 热态 perform 约 1 秒，但冷态
// 首次 perform 曾跑 27 秒——进程启动 + Vision 引擎冷加载全压在用户松手
// 之后。本层在截图热键按下时（start_capture）就把子进程拉起并跑一次
// 预热识别，子进程与引擎跨次截图复用；468 的 vision_ocr_path 本体不动，
// 常驻进程里调的仍是同一个生产函数。
//
// 协议（stdin/stdout 行协议）：父进程每行写一个 PNG 路径（或预热令牌
// __warmup__），子进程每请求回一帧：成功 `OK <字节数>\n<原文>`，失败
// `ERR <单行原因>\n`。请求严格串行（截图单会话约束保证同一时刻至多一个
// 真请求，预热与真请求共用同一把锁串行化）。

/// 预热图：222x66 白底黑字点阵「HELLO」PNG（193 字节）。用真文字图预热是
/// 为了让解码→请求→perform→读结果整条链都真跑一遍，而不是空转。
const WARMUP_PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 222, 0, 0, 0, 66, 8, 0, 0, 0,
    0, 29, 168, 55, 83, 0, 0, 0, 136, 73, 68, 65, 84, 120, 218, 237, 214, 65, 10, 128, 48, 12, 4, 192,
    252, 255, 211, 10, 94, 77, 37, 16, 133, 80, 103, 143, 101, 105, 58, 167, 38, 142, 173, 19, 120, 120,
    120, 120, 120, 120, 120, 120, 120, 195, 120, 113, 37, 41, 221, 206, 227, 49, 149, 59, 43, 83, 42, 253, 213, 92, 60, 60, 60, 188, 153, 188, 119, 31, 221, 111, 38, 239, 196, 195, 195, 195, 195, 195, 195, 195, 195, 27, 201, 171, 47, 202, 165, 165, 22, 15, 15, 15, 239, 7, 60, 255, 30, 30, 30, 30, 30, 30, 30, 30, 30, 222, 28, 94, 103, 249, 238, 52, 87, 253, 164, 131, 135, 135, 135, 247, 49, 111, 191, 224, 225, 225, 225, 225, 225, 225, 225, 225, 13, 200, 9, 129, 105, 203, 187, 244, 164, 172, 31, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

const OCR_WARMUP_TOKEN: &str = "__warmup__";

/// 编码一帧成功响应（纯函数，CI 集成测试 t09 往返钉住协议）
fn ocr_frame_ok(text: &str) -> Vec<u8> {
    let mut v = format!("OK {}\n", text.len()).into_bytes();
    v.extend_from_slice(text.as_bytes());
    v
}

/// 编码一帧失败响应（原因压成单行）
fn ocr_frame_err(msg: &str) -> Vec<u8> {
    let clean: String = msg.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
    format!("ERR {clean}\n").into_bytes()
}

/// 从字节流读一帧（父进程读子进程 stdout 用；纯逻辑，t09 往返钉住）：
/// Ok(Some(Ok(text))) 成功帧、Ok(Some(Err(msg))) 失败帧、Ok(None) 流结束。
fn ocr_read_frame<R: std::io::BufRead>(r: &mut R) -> std::io::Result<Option<Result<String, String>>> {
    let mut head = String::new();
    let n = r.read_line(&mut head)?;
    if n == 0 {
        return Ok(None);
    }
    let head = head.trim_end_matches(['\n', '\r']);
    if let Some(rest) = head.strip_prefix("OK ") {
        let len: usize = rest.trim().parse().map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, "OCR 帧长度非法")
        })?;
        let mut buf = vec![0u8; len];
        r.read_exact(&mut buf)?;
        Ok(Some(Ok(String::from_utf8_lossy(&buf).into_owned())))
    } else if let Some(msg) = head.strip_prefix("ERR ") {
        Ok(Some(Err(msg.to_string())))
    } else {
        Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "OCR 帧头非法"))
    }
}

/// 一次截图 OCR 的总预算（v0.1.577 单一预算；v0.1.578 放宽到 25 秒容纳
/// 快慢双档阶梯）：所有档位与回退共用同一个 deadline，不再叠加全新时限。
const OCR_TOTAL_BUDGET: Duration = Duration::from_secs(25);
/// Accurate 档短缰绳（v0.1.578）：Ethan 机上 Accurate perform 对小图也
/// 挂死（diag 实证：req ready 后再无 perform 回帧），Accurate 只给 6 秒，
/// 超时杀进程改走 Fast 档用剩余预算——能出字优先，不假装 Accurate。
const OCR_ACCURATE_LEASH: Duration = Duration::from_secs(6);

/// OCR 识别档位（v0.1.578 快慢双档）：Accurate = VNRecognitionLevelAccurate
/// + 语言校正；Fast = VNRecognitionLevelFast + 关语言校正（更快、质量略降，
/// diag 与文案如实标注 via=fast，不冒充 Accurate）。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum OcrTier {
    Accurate,
    Fast,
}

impl OcrTier {
    fn label(self) -> &'static str {
        match self {
            OcrTier::Accurate => "accurate",
            OcrTier::Fast => "fast",
        }
    }
    /// VNRecognitionLevel 原始值：Accurate=0、Fast=1
    fn level(self) -> i64 {
        match self {
            OcrTier::Accurate => 0,
            OcrTier::Fast => 1,
        }
    }
    fn language_correction(self) -> bool {
        matches!(self, OcrTier::Accurate)
    }
}

fn ocr_tier_from_str(s: &str) -> OcrTier {
    if s.trim() == "fast" { OcrTier::Fast } else { OcrTier::Accurate }
}

/// 档位阶梯（纯函数，CI t12 钉住）：本机记着 Fast 能跑通就直接走 Fast，
/// 不再每次先在 Accurate 上挂 6 秒；记着 Accurate（或无记录）先 Accurate、
/// 超时再降 Fast。
fn ocr_tier_ladder(preferred: OcrTier) -> &'static [OcrTier] {
    match preferred {
        OcrTier::Accurate => &[OcrTier::Accurate, OcrTier::Fast],
        OcrTier::Fast => &[OcrTier::Fast],
    }
}

/// 单档 deadline（纯函数）：Accurate 只给短缰绳（从本次 OCR 起点算），
/// Fast 用满总预算剩余。
fn ocr_tier_deadline(tier: OcrTier, start: std::time::Instant, total_deadline: std::time::Instant) -> std::time::Instant {
    match tier {
        OcrTier::Accurate => std::cmp::min(start + OCR_ACCURATE_LEASH, total_deadline),
        OcrTier::Fast => total_deadline,
    }
}

/// 本机档位记录（~/.ai-credit-manager/translator/ocr-tier.txt，仅本机）：
/// 哪档在本机跑通过就记哪档，下次启动直接用它。
fn ocr_tier_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager").join("translator").join("ocr-tier.txt"))
}

fn ocr_load_tier() -> OcrTier {
    ocr_tier_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|s| ocr_tier_from_str(&s))
        .unwrap_or(OcrTier::Accurate)
}

fn ocr_save_tier(tier: OcrTier) {
    if let Some(p) = ocr_tier_path() {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&p, tier.label());
    }
}

/// 常驻协议请求串（纯函数）：Fast 档加 `fast\t` 前缀，Accurate 保持裸路径
/// （与旧协议兼容）；预热令牌同理分档。
fn ocr_warm_request_line(path: &str, tier: OcrTier) -> String {
    match tier {
        OcrTier::Accurate => path.to_string(),
        OcrTier::Fast => format!("fast\t{path}"),
    }
}

fn ocr_warmup_token(tier: OcrTier) -> &'static str {
    match tier {
        OcrTier::Accurate => OCR_WARMUP_TOKEN,
        OcrTier::Fast => "__warmup_fast__",
    }
}

/// 解析常驻请求串（纯函数）：返回（档位， 路径或预热标记）。
fn ocr_parse_request(req: &str) -> (OcrTier, &str) {
    if req == "__warmup_fast__" {
        (OcrTier::Fast, OCR_WARMUP_TOKEN)
    } else if let Some(rest) = req.strip_prefix("fast\t") {
        (OcrTier::Fast, rest)
    } else {
        (OcrTier::Accurate, req)
    }
}
/// 预热预算（v0.1.577）：预热在热键注册时就开始，12 秒足够跑完冷加载；
/// 缩短于真请求预算，避免预热长时间占着常驻进程。
const OCR_WARMUP_BUDGET: Duration = Duration::from_secs(12);
/// 真请求抢占预热的阈值：预热已在常驻进程里跑超过 1.5 秒时，真请求不再
/// 排在它后面等，而是杀掉重拉只跑真图（预热图与真图都要付冷加载，排队
/// 等预热跑完再跑真图只会更慢；1.5 秒内则排队，预热大概率马上收尾）。
const OCR_WARMUP_PREEMPT_AFTER: Duration = Duration::from_millis(1500);
/// 回退一次性子进程所需的最小剩余预算：剩余不足 2 秒时冷启动一次性进程
/// 不可能跑完，直接按预算耗尽报错，不做无意义的叠加等待。
const OCR_FALLBACK_MIN_REMAINING: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum OcrFailKind {
    /// 快速失败：启动失败/写入失败/帧协议错误/输出结束——可回退一次性进程
    Fast,
    /// 预算内未等到回帧——直接报超时，不回退叠加等待
    Timeout,
    /// 子进程回了 ERR 帧（Vision 本身识别失败）——回退同引擎无意义，直接报
    Frame,
}

struct OcrWarmError {
    kind: OcrFailKind,
    message: String,
}

impl OcrWarmError {
    fn fast(message: impl Into<String>) -> Self {
        Self { kind: OcrFailKind::Fast, message: message.into() }
    }
    fn timeout(message: impl Into<String>) -> Self {
        Self { kind: OcrFailKind::Timeout, message: message.into() }
    }
    fn frame(message: impl Into<String>) -> Self {
        Self { kind: OcrFailKind::Frame, message: message.into() }
    }
}

fn ocr_budget_deadline(start: std::time::Instant) -> std::time::Instant {
    start + OCR_TOTAL_BUDGET
}

fn ocr_remaining(now: std::time::Instant, deadline: std::time::Instant) -> Duration {
    deadline.saturating_duration_since(now)
}

/// 回退判定（纯函数，CI t11 钉住）：只有快速失败且剩余预算够一次性进程
/// 冷启动时才回退；超时与 ERR 帧不回退，避免总等待叠加。
fn ocr_should_fallback(kind: OcrFailKind, remaining: Duration) -> bool {
    kind == OcrFailKind::Fast && remaining >= OCR_FALLBACK_MIN_REMAINING
}

/// 超时文案（纯函数）：写真实原因与实际等待秒数，不再写死「30 秒」。
fn ocr_timeout_message(elapsed: Duration, reason: &str) -> String {
    let secs = elapsed.as_secs().max(1);
    format!("识别超时：本地识别进程 {secs} 秒内没有返回结果（{reason}），请重试；反复出现请把诊断日志发给开发者")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum WarmReqKind {
    Warmup,
    Real,
}

struct WarmWaiter {
    id: u64,
    kind: WarmReqKind,
    enqueued_at: std::time::Instant,
    tx: std::sync::mpsc::Sender<Result<String, OcrWarmError>>,
}

struct WarmOcr {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    /// 回帧分发队列（v0.1.577）：读帧线程按 FIFO 把帧交给等待者。旧实现
    /// 全程持 WARM_OCR 锁等回帧，预热线程占锁时真请求只能干等到 deadline；
    /// 分发队列让锁只覆盖「确保进程+入队+写请求」一小段，等回帧不持锁，
    /// 真请求还能按阈值抢占预热。
    waiters: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<WarmWaiter>>>,
}

struct WarmOcrState {
    proc: Option<WarmOcr>,
    warmed: bool,
    warmup_in_flight: bool,
    next_waiter_id: u64,
}

static WARM_OCR: Mutex<WarmOcrState> = Mutex::new(WarmOcrState {
    proc: None,
    warmed: false,
    warmup_in_flight: false,
    next_waiter_id: 1,
});

fn warm_spawn() -> Result<WarmOcr, String> {
    use std::io::BufReader;
    use std::process::{Command, Stdio};
    let exe = std::env::current_exe().map_err(|e| format!("找不到程序本体（{e}）"))?;
    let mut child = Command::new(&exe)
        .arg("--acm-ocr-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动常驻识别进程（{e}）"))?;
    let stdin = child.stdin.take().ok_or("常驻识别进程 stdin 不可用")?;
    let stdout = child.stdout.take().ok_or("常驻识别进程 stdout 不可用")?;
    let waiters: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<WarmWaiter>>> =
        std::sync::Arc::new(std::sync::Mutex::new(std::collections::VecDeque::new()));
    let reader_waiters = std::sync::Arc::clone(&waiters);
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match ocr_read_frame(&mut reader) {
                Ok(Some(frame)) => {
                    let waiter = reader_waiters.lock().ok().and_then(|mut q| q.pop_front());
                    match waiter {
                        Some(w) => {
                            let mapped = match frame {
                                Ok(text) => Ok(text),
                                Err(msg) => Err(OcrWarmError::frame(msg)),
                            };
                            let _ = w.tx.send(mapped);
                        }
                        None => break,
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    if let Ok(mut q) = reader_waiters.lock() {
                        while let Some(w) = q.pop_front() {
                            let _ = w.tx.send(Err(OcrWarmError::fast(format!("常驻识别进程帧错误：{e}"))));
                        }
                    }
                    break;
                }
            }
        }
        // 输出结束（进程退出/被杀）：剩余等待者全部按快速失败收尾
        if let Ok(mut q) = reader_waiters.lock() {
            while let Some(w) = q.pop_front() {
                let _ = w.tx.send(Err(OcrWarmError::fast("常驻识别进程输出已结束")));
            }
        }
    });
    diag("ocr-warm-spawn", &format!("exe={}", exe.display()));
    Ok(WarmOcr { child, stdin, waiters })
}

fn warm_kill(state: &mut WarmOcrState) {
    if let Some(mut p) = state.proc.take() {
        let _ = p.child.kill();
        let _ = p.child.wait();
    }
    state.warmed = false;
}

/// 向常驻 OCR 进程发一个请求（路径或 __warmup__ 令牌），deadline 内等回帧。
/// 锁只覆盖确保进程/入队/写请求，等回帧不持锁；真请求发现队首是已跑
/// 超过阈值的预热时杀进程重拉只跑真图（理由见 OCR_WARMUP_PREEMPT_AFTER）。
fn ocr_warm_request(req: &str, deadline: std::time::Instant, kind: WarmReqKind) -> Result<String, OcrWarmError> {
    use std::io::Write;
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, OcrWarmError>>();
    {
        let mut guard = WARM_OCR
            .lock()
            .map_err(|_| OcrWarmError::fast("常驻识别进程状态异常"))?;
        // 进程已退出 → 清掉重拉
        if let Some(p) = guard.proc.as_mut() {
            if matches!(p.child.try_wait(), Ok(Some(_)) | Err(_)) {
                guard.proc = None;
                guard.warmed = false;
            }
        }
        // 真请求抢占预热：队首预热已跑过阈值就杀掉重拉
        if kind == WarmReqKind::Real {
            let should_preempt = match guard.proc.as_ref() {
                Some(p) => match p.waiters.lock() {
                    Ok(q) => q
                        .front()
                        .map(|w| w.kind == WarmReqKind::Warmup && w.enqueued_at.elapsed() >= OCR_WARMUP_PREEMPT_AFTER)
                        .unwrap_or(false),
                    Err(_) => false,
                },
                None => false,
            };
            if should_preempt {
                diag("ocr-warm-preempt", "real-request-over-warmup");
                warm_kill(&mut guard);
            }
        }
        if guard.proc.is_none() {
            guard.proc = Some(warm_spawn().map_err(OcrWarmError::fast)?);
        }
        let waiter_id = guard.next_waiter_id;
        guard.next_waiter_id += 1;
        let proc = guard.proc.as_mut().expect("warm proc just ensured");
        // 先入队再写请求：回帧可能写完立刻到，读帧线程靠队列顺序分发
        match proc.waiters.lock() {
            Ok(mut q) => q.push_back(WarmWaiter {
                id: waiter_id,
                kind,
                enqueued_at: std::time::Instant::now(),
                tx,
            }),
            Err(_) => return Err(OcrWarmError::fast("常驻识别进程状态异常")),
        }
        if writeln!(proc.stdin, "{req}").and_then(|_| proc.stdin.flush()).is_err() {
            if let Ok(mut q) = proc.waiters.lock() {
                q.retain(|w| w.id != waiter_id);
            }
            warm_kill(&mut guard);
            return Err(OcrWarmError::fast("常驻识别进程写入失败"));
        }
    }
    let remain = ocr_remaining(std::time::Instant::now(), deadline);
    if remain.is_zero() {
        if let Ok(mut guard) = WARM_OCR.lock() {
            warm_kill(&mut guard);
        }
        return Err(OcrWarmError::timeout("常驻识别进程响应超时"));
    }
    match rx.recv_timeout(remain) {
        Ok(result) => result,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            // 预算到点：杀掉常驻进程，避免它继续占着队列堵下一次请求
            if let Ok(mut guard) = WARM_OCR.lock() {
                warm_kill(&mut guard);
            }
            Err(OcrWarmError::timeout("常驻识别进程响应超时"))
        }
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err(OcrWarmError::fast("常驻识别进程输出已结束"))
        }
    }
}

/// 预热：已预热过或预热进行中就跳过；否则后台线程发预热令牌，子进程对
/// 内置 HELLO 图跑一次完整 vision_ocr_path。成功或 ERR 帧都算引擎已
/// exercising 过、标记 warmed；进程级失败（超时/断连/被真请求抢占）不标记。
fn ocr_warmup_async() {
    {
        let Ok(mut state) = WARM_OCR.lock() else { return };
        if state.warmup_in_flight || (state.warmed && state.proc.is_some()) {
            return;
        }
        state.warmup_in_flight = true;
    }
    std::thread::spawn(|| {
        // v0.1.578 双档预热：按本机记录档位阶梯预热——Accurate 只给短缰绳，
        // 超时改预热 Fast 并记住档位（Ethan 机 Accurate 预热 perform 本身
        // 挂死，旧单档预热每次都白等满预算）。总预热预算不变（12 秒）。
        let t0 = std::time::Instant::now();
        let total_deadline = t0 + OCR_WARMUP_BUDGET;
        let preferred = ocr_load_tier();
        let mut last_err: Option<OcrWarmError> = None;
        for tier in ocr_tier_ladder(preferred) {
            let tier = *tier;
            let deadline = ocr_tier_deadline(tier, t0, total_deadline);
            match ocr_warm_request(ocr_warmup_token(tier), deadline, WarmReqKind::Warmup) {
                Ok(_) => {
                    ocr_save_tier(tier);
                    if let Ok(mut state) = WARM_OCR.lock() {
                        state.warmup_in_flight = false;
                        state.warmed = true;
                    }
                    diag("ocr-warm-ready", &format!("tier={} ms={}", tier.label(), t0.elapsed().as_millis()));
                    return;
                }
                Err(e) => {
                    let is_timeout = e.kind == OcrFailKind::Timeout;
                    let is_frame = e.kind == OcrFailKind::Frame;
                    diag("ocr-warm-fail", &format!("tier={} kind={:?} {}", tier.label(), e.kind, e.message));
                    last_err = Some(e);
                    if is_frame {
                        // ERR 帧说明引擎真跑过（只是预热图识别报错），标记 warmed 防反复预热
                        if let Ok(mut state) = WARM_OCR.lock() {
                            state.warmup_in_flight = false;
                            if state.proc.is_some() {
                                state.warmed = true;
                            }
                        }
                        return;
                    }
                    if is_timeout && tier == OcrTier::Accurate {
                        diag("ocr-tier-fallback", "warmup accurate->fast");
                        continue;
                    }
                    break;
                }
            }
        }
        if let Ok(mut state) = WARM_OCR.lock() {
            state.warmup_in_flight = false;
        }
        if let Some(e) = last_err {
            diag("ocr-warm-fail", &format!("exhausted {}", e.message));
        }
    });
}

/// 常驻 OCR 子进程主循环（main.rs 拦截 --acm-ocr-server 走这里）：
/// 逐行读路径（或预热令牌），每行跑一次 468 的 vision_ocr_path 并回一帧；
/// stdin 关闭（主进程退出/杀进程）即退出。单请求内部耗时落盘分段。
pub fn run_ocr_server() -> i32 {
    use std::io::{BufRead, Write};
    diag("ocr-server-start", "");
    let stdin = std::io::stdin();
    let mut lines = stdin.lock().lines();
    let stdout = std::io::stdout();
    while let Some(Ok(line)) = lines.next() {
        let req = line.trim();
        if req.is_empty() {
            continue;
        }
        let t0 = std::time::Instant::now();
        let result = run_ocr_server_one(req);
        diag(
            "ocr-server-perform",
            &format!("ms={} ok={}", t0.elapsed().as_millis(), result.is_ok()),
        );
        let frame = match &result {
            Ok(text) => ocr_frame_ok(text),
            Err(e) => ocr_frame_err(e),
        };
        let mut out = stdout.lock();
        if out.write_all(&frame).and_then(|_| out.flush()).is_err() {
            break;
        }
    }
    diag("ocr-server-exit", "");
    0
}

fn run_ocr_server_one(req: &str) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let (tier, target) = ocr_parse_request(req);
        if target == OCR_WARMUP_TOKEN {
            let path = std::env::temp_dir().join(format!("acm-ocr-warmup-{}.png", std::process::id()));
            std::fs::write(&path, WARMUP_PNG).map_err(|e| format!("预热图写盘失败：{e}"))?;
            let r = mac::vision_ocr_path_tier(&path, tier);
            let _ = std::fs::remove_file(&path);
            return r;
        }
        mac::vision_ocr_path_tier(std::path::Path::new(target), tier)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = req;
        Err("OCR 仅支持 macOS".to_string())
    }
}

/// 单档尝试：常驻优先；常驻快速失败（启动/写入/帧协议错误）且本档
/// deadline 仍有剩余时回退同档一次性子进程（v0.1.577 口径保留）。
fn ocr_attempt_tier(
    png: &std::path::Path,
    tier: OcrTier,
    attempt_deadline: std::time::Instant,
    started_at: std::time::Instant,
    session: u64,
) -> Result<String, OcrWarmError> {
    let req = ocr_warm_request_line(&png.to_string_lossy(), tier);
    match ocr_warm_request(&req, attempt_deadline, WarmReqKind::Real) {
        Ok(text) => Ok(text),
        Err(e) => {
            let remaining = ocr_remaining(std::time::Instant::now(), attempt_deadline);
            diag(
                "ocr-warm-fail",
                &format!("tier={} kind={:?} remaining_ms={} {}", tier.label(), e.kind, remaining.as_millis(), e.message),
            );
            // 会话已被用户关闭：不许再回退一次性子进程白跑（capture 线程会丢弃结果）
            if shot_session_cancelled(session) {
                return Err(OcrWarmError::fast("识别已取消"));
            }
            if ocr_should_fallback(e.kind, remaining) {
                diag("ocr-warm-fallback", &format!("tier={} {}", tier.label(), e.message));
                ocr_via_subprocess_oneshot(png, tier, attempt_deadline, started_at)
            } else {
                Err(e)
            }
        }
    }
}

/// OCR 执行分发（v0.1.473 常驻优先；v0.1.577 单一总预算；v0.1.578 快慢
/// 双档阶梯）：按本机记录档位走阶梯——Accurate 只给 6 秒短缰绳，超时
/// 杀进程改走 Fast 用剩余总预算（25 秒），Fast 跑通后记住档位下次直走；
/// ERR 帧（引擎真报错）不换档、直接报真实原因；会话已被用户关闭时
/// 立刻收尾（capture 线程会丢弃结果，不再白跑后续档位）。
fn ocr_via_subprocess(png: &std::path::Path, session: u64) -> Result<String, String> {
    let t0 = std::time::Instant::now();
    let deadline = ocr_budget_deadline(t0);
    let preferred = ocr_load_tier();
    diag("ocr-budget", &format!("total_ms={} preferred={}", OCR_TOTAL_BUDGET.as_millis(), preferred.label()));
    for tier in ocr_tier_ladder(preferred) {
        let tier = *tier;
        if shot_session_cancelled(session) {
            diag("ocr-cancelled", &format!("n={session} tier={}", tier.label()));
            return Err("识别已取消".to_string());
        }
        let attempt_deadline = ocr_tier_deadline(tier, t0, deadline);
        match ocr_attempt_tier(png, tier, attempt_deadline, t0, session) {
            Ok(text) => {
                ocr_save_tier(tier);
                diag("ocr-done", &format!("via={} ms={}", tier.label(), t0.elapsed().as_millis()));
                return Ok(text);
            }
            Err(e) => {
                if e.kind == OcrFailKind::Timeout && tier == OcrTier::Accurate {
                    let remaining = ocr_remaining(std::time::Instant::now(), deadline);
                    if remaining >= OCR_FALLBACK_MIN_REMAINING && !shot_session_cancelled(session) {
                        diag("ocr-tier-fallback", &format!("accurate->fast remaining_ms={}", remaining.as_millis()));
                        continue;
                    }
                }
                if e.kind == OcrFailKind::Frame {
                    return Err(e.message);
                }
                if e.kind == OcrFailKind::Timeout {
                    return Err(ocr_timeout_message(
                        t0.elapsed(),
                        &format!("{}档未返回（{}）", if tier == OcrTier::Fast { "快速" } else { "精确" }, e.message),
                    ));
                }
                return Err(e.message);
            }
        }
    }
    Err(ocr_timeout_message(t0.elapsed(), "识别进程未返回"))
}

/// 以当前 exe 自启 OCR 子进程（--acm-ocr 隐藏模式，见 main.rs 的拦截）：
/// 与常驻路径共用同一总预算 deadline（v0.1.577），到点强杀；子进程崩溃/
/// 非零退出只变成 Err，绝不影响主进程。
fn ocr_via_subprocess_oneshot(png: &std::path::Path, tier: OcrTier, deadline: std::time::Instant, started_at: std::time::Instant) -> Result<String, OcrWarmError> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let _ = started_at;
    let exe = std::env::current_exe()
        .map_err(|e| OcrWarmError::fast(format!("识别失败：找不到程序本体（{e}）")))?;
    diag("ocr-spawn", &format!("exe={} tier={}", exe.display(), tier.label()));
    let mut cmd = Command::new(&exe);
    cmd.arg("--acm-ocr").arg("--image").arg(png);
    if tier == OcrTier::Fast {
        cmd.arg("--fast");
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| OcrWarmError::fast(format!("识别失败：无法启动识别子进程（{e}）")))?;
    // stdout/stderr 各开一个线程读完，避免管道写满把子进程堵死
    let mut out_pipe = child.stdout.take();
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(p) = out_pipe.as_mut() {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    let mut err_pipe = child.stderr.take();
    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(p) = err_pipe.as_mut() {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    // v0.1.577：与常驻路径共用同一总预算 deadline，不再自带全新 30 秒；
    // 超时文案写实际等待秒数与真实原因（464 实机小选区也挂满超时，
    // 旧文案甩锅「区域太大」是误导，文案口径不变、只换真实秒数）
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    diag("ocr-fail", &format!("subprocess-timeout tier={} budget_ms={}", tier.label(), OCR_TOTAL_BUDGET.as_millis()));
                    return Err(OcrWarmError::timeout("一次性识别进程未返回"));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(OcrWarmError::frame(format!("识别失败：等待子进程出错（{e}）"))),
        }
    };
    let out = out_thread.join().unwrap_or_default();
    let errb = err_thread.join().unwrap_or_default();
    if status.success() {
        Ok(String::from_utf8_lossy(&out).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&errb).trim().to_string();
        let code = status.code().map(|c| c.to_string()).unwrap_or_else(|| "信号终止".to_string());
        diag("ocr-fail", &format!("exit={code} stderr={}", stderr.chars().take(200).collect::<String>()));
        Err(OcrWarmError::frame(if stderr.is_empty() {
            format!("本地 OCR 识别失败（识别进程异常退出，码 {code}），再试一次")
        } else {
            format!("本地 OCR 识别失败：{}", stderr.chars().take(120).collect::<String>())
        }))
    }
}

/// OCR 子进程入口（main.rs 在 Tauri builder 之前拦截 --acm-ocr 走这里）：
/// 对 --image 指定的 PNG 跑 Vision OCR，识别文本写 stdout，错误写 stderr。
/// 返回进程退出码：0 成功，1 识别失败，2 参数/平台问题。
/// v0.1.465 子进程面包屑：父进程只看得到 spawn 与超时，子进程内部三行
/// （ocr-child-start / ocr-child-ocr-done / ocr-child-exit）把下次超时拆开
/// 定性——没有 start = 死在进程启动/拦截之前；有 start 没 ocr-done = 卡在
/// Vision 调用内；有 ocr-done 没 exit = 卡在回传/退出。464 实机子进程挂满
/// 25 秒被强杀时，这三行一行都没有（旧版子进程不写日志），无从定性。
pub fn run_ocr_cli(args: &[String]) -> i32 {
    diag("ocr-child-start", &format!("args={}", args.len()));
    let code = run_ocr_cli_inner(args);
    diag("ocr-child-exit", &format!("code={code}"));
    code
}

fn run_ocr_cli_inner(args: &[String]) -> i32 {
    let mut image: Option<String> = None;
    let mut tier = OcrTier::Accurate;
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--image" {
            image = it.next().cloned();
        } else if a == "--fast" {
            tier = OcrTier::Fast;
        }
    }
    let _ = tier; // 非 macOS 分支不用它，消 unused 警告
    let Some(image) = image else {
        eprintln!("缺少 --image 参数");
        return 2;
    };
    let _ = &image; // 非 macOS 分支不用它，消 unused 警告
    #[cfg(target_os = "macos")]
    {
        let t0 = std::time::Instant::now();
        let r = mac::vision_ocr_path_tier(std::path::Path::new(&image), tier);
        // v0.1.473 分段计时：一次性子进程内 OCR 总耗时（与常驻进程的
        // ocr-server-perform 对照，验收预热收益时两条路径都有数）
        diag("ocr-child-total", &format!("ms={} ok={}", t0.elapsed().as_millis(), r.is_ok()));
        match r {
            Ok(text) => {
                diag("ocr-child-ocr-done", &format!("chars={}", text.chars().count()));
                use std::io::Write;
                let _ = std::io::stdout().write_all(text.as_bytes());
                0
            }
            Err(e) => {
                diag("ocr-child-ocr-done", &format!("err={}", e.chars().take(120).collect::<String>()));
                eprintln!("{e}");
                1
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        eprintln!("OCR 仅支持 macOS");
        2
    }
}

// ---------------- macOS FFI ----------------

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void, CString};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    // ---- CoreGraphics / ApplicationServices / CoreFoundation ----
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGPointF {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGSizeF {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct CGRectF {
        origin: CGPointF,
        size: CGSizeF,
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        // kAXTrustedCheckOptionPrompt：官方导出的 CFStringRef 常量（选项字典的
        // key），v0.1.465 起正规声明取用，不再用 NSString 手拼同名串。
        static kAXTrustedCheckOptionPrompt: *const c_void;
        // v0.1.509 粘贴前焦点确认：AX 元素属性读写与 AXValue 解包（定位聊天输入框）
        fn AXUIElementCreateApplication(pid: i32) -> *mut c_void;
        fn AXUIElementCopyAttributeValue(element: *const c_void, attribute: *const c_void, value: *mut *const c_void) -> i32;
        fn AXUIElementSetAttributeValue(element: *const c_void, attribute: *const c_void, value: *const c_void) -> i32;
        fn AXValueGetValue(value: *const c_void, value_type: i32, value_ptr: *mut c_void) -> bool;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *const c_void) -> CGPointF;
        fn CGEventCreateKeyboardEvent(source: *const c_void, keycode: u16, keydown: bool) -> *mut c_void;
        fn CGEventSetFlags(event: *mut c_void, flags: u64);
        fn CGEventPost(tap: u32, event: *mut c_void);
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
        fn CGWindowListCopyWindowInfo(options: u32, relative_to_window: u32) -> *const c_void;
        fn CGMainDisplayID() -> u32;
        fn CGDisplayBounds(display: u32) -> CGRectF;
        // v0.1.468 OCR 新路径：CGImageSource 解码出的 CGImage 尺寸/释放。
        fn CGImageGetWidth(image: *mut c_void) -> usize;
        fn CGImageGetHeight(image: *mut c_void) -> usize;
        fn CGImageRelease(image: *mut c_void);
    }

    // v0.1.468 OCR 新路径：ImageIO 的 CGImageSource 是纯 C 接口，PNG 解码
    // 不再经 NSData/ObjC 消息（旧 initWithData: 路径是卡死嫌疑段之一）。
    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        fn CGImageSourceCreateWithData(data: *const c_void, options: *const c_void) -> *mut c_void;
        fn CGImageSourceCreateImageAtIndex(source: *mut c_void, index: usize, options: *const c_void) -> *mut c_void;
    }

    // CFDictionaryCreate 的回调结构体：本模块只取官方常量
    // kCFTypeDictionaryKeyCallBacks / kCFTypeDictionaryValueCallBacks 的地址
    // 传给 CFDictionaryCreate，从不按值读写，字段布局按官方头文件声明即可。
    #[repr(C)]
    struct CfDictKeyCallbacks {
        version: isize,
        retain: *const c_void,
        release: *const c_void,
        copy_description: *const c_void,
        equal: *const c_void,
        hash: *const c_void,
    }
    #[repr(C)]
    struct CfDictValueCallbacks {
        version: isize,
        retain: *const c_void,
        release: *const c_void,
        copy_description: *const c_void,
        equal: *const c_void,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
        fn CFRetain(cf: *const c_void) -> *const c_void;
        fn CFEqual(a: *const c_void, b: *const c_void) -> bool;
        fn CFStringGetLength(s: *const c_void) -> isize;
        fn CFStringGetCString(s: *const c_void, buffer: *mut c_char, buffer_size: isize, encoding: u32) -> bool;
        fn CFArrayGetCount(arr: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(arr: *const c_void, idx: isize) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFNumberGetValue(num: *const c_void, the_type: i32, value_ptr: *mut c_void) -> bool;
        fn CFStringCreateWithCString(alloc: *const c_void, c_str: *const c_char, encoding: u32) -> *const c_void;
        // v0.1.465：prompt 选项字典改走正规 CF 接口构造（见 ax_prompt_options_dict）
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> *const c_void;
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: CfDictKeyCallbacks;
        static kCFTypeDictionaryValueCallBacks: CfDictValueCallbacks;
        // v0.1.468 OCR 新路径：字节→CFData（喂 CGImageSource 解码）与调用线程
        // runloop 泵（等 Vision worker 线程时不死等，见 vision_ocr）。
        fn CFDataCreate(allocator: *const c_void, bytes: *const u8, length: isize) -> *const c_void;
        fn CFRunLoopRunInMode(mode: *const c_void, seconds: f64, return_after_source_handled: bool) -> i32;
        static kCFRunLoopDefaultMode: *const c_void;
    }

    // Vision / Foundation 只经 libobjc 动态消息调用，没有链接期符号；
    // 用一个从不调用的锚点函数让链接器把两个 framework 挂上，保证运行时类可达。
    #[link(name = "Vision", kind = "framework")]
    #[link(name = "Foundation", kind = "framework")]
    extern "C" {
        fn acm_translator_framework_anchor();
    }

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(ctx: *mut c_void);
    }

    type Id = *mut c_void;
    type Sel = *mut c_void;

    fn sel(name: &str) -> Sel {
        let c = CString::new(name).unwrap_or_default();
        unsafe { sel_registerName(c.as_ptr()) }
    }

    fn class(name: &str) -> Id {
        let c = CString::new(name).unwrap_or_default();
        unsafe { objc_getClass(c.as_ptr()) }
    }

    // objc_msgSend 的几种常用签名（ARM64/x86_64 下 id/整数/bool 参数都走寄存器）
    unsafe fn msg_id(recv: Id, sel: Sel) -> Id {
        let f: extern "C" fn(Id, Sel) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel)
    }
    unsafe fn msg_void(recv: Id, sel: Sel) {
        let f: extern "C" fn(Id, Sel) = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel)
    }
    unsafe fn msg_id_cstr(recv: Id, sel: Sel, arg: *const c_char) -> Id {
        let f: extern "C" fn(Id, Sel, *const c_char) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_id_id(recv: Id, sel: Sel, arg: Id) -> Id {
        let f: extern "C" fn(Id, Sel, Id) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_id_id_id(recv: Id, sel: Sel, a: Id, b: Id) -> Id {
        let f: extern "C" fn(Id, Sel, Id, Id) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, a, b)
    }
    unsafe fn msg_void_id(recv: Id, sel: Sel, arg: Id) {
        let f: extern "C" fn(Id, Sel, Id) = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_void_i64(recv: Id, sel: Sel, arg: i64) {
        let f: extern "C" fn(Id, Sel, i64) = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_void_bool(recv: Id, sel: Sel, arg: bool) {
        let f: extern "C" fn(Id, Sel, bool) = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_usize(recv: Id, sel: Sel) -> usize {
        let f: extern "C" fn(Id, Sel) -> usize = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel)
    }
    unsafe fn msg_id_usize(recv: Id, sel: Sel, arg: usize) -> Id {
        let f: extern "C" fn(Id, Sel, usize) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    // v0.1.509 Agent 送达用：bool 返回 + NSUInteger 参数（activateWithOptions:）、
    // pid_t 返回（processIdentifier）、id 返回 + pid_t 参数（runningApplicationWithProcessIdentifier:）
    unsafe fn msg_bool_usize(recv: Id, sel: Sel, arg: usize) -> bool {
        let f: extern "C" fn(Id, Sel, usize) -> bool = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, arg)
    }
    unsafe fn msg_i32(recv: Id, sel: Sel) -> i32 {
        let f: extern "C" fn(Id, Sel) -> i32 = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel)
    }
    unsafe fn msg_arr_objs(recv: Id, sel: Sel, objs: *const Id, count: usize) -> Id {
        let f: extern "C" fn(Id, Sel, *const Id, usize) -> Id = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, objs, count)
    }
    unsafe fn msg_perform(recv: Id, sel: Sel, requests: Id, error: *mut Id) -> bool {
        let f: extern "C" fn(Id, Sel, Id, *mut Id) -> bool = std::mem::transmute(objc_msgSend as usize);
        f(recv, sel, requests, error)
    }
    unsafe fn ns_string(s: &str) -> Id {
        let cls = class("NSString");
        if cls.is_null() {
            return std::ptr::null_mut();
        }
        let c = CString::new(s).unwrap_or_default();
        msg_id_cstr(cls, sel("stringWithUTF8String:"), c.as_ptr())
    }

    unsafe fn ns_utf8(obj: Id) -> Option<String> {
        if obj.is_null() {
            return None;
        }
        let f: extern "C" fn(Id, Sel) -> *const c_char = std::mem::transmute(objc_msgSend as usize);
        let p = f(obj, sel("UTF8String"));
        if p.is_null() {
            return None;
        }
        Some(std::ffi::CStr::from_ptr(p).to_string_lossy().into_owned())
    }

    // ---- 权限 ----

    pub fn ax_trusted() -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    /// 构造 prompt 选项字典 { kAXTrustedCheckOptionPrompt: kCFBooleanTrue }。
    /// v0.1.465 改法：全程正规 CoreFoundation C 接口——CFDictionaryCreate +
    /// 官方导出的 key 常量（kAXTrustedCheckOptionPrompt）、值常量
    /// （kCFBooleanTrue）与回调结构体（kCFTypeDictionary*CallBacks），零
    /// objc_msgSend 手拼。背景：旧实现用 transmuted msgSend 拼
    /// NSMutableDictionary，与 453 探针 ax_trusted_opts 同构，而后者已被实机
    /// diag.log + 代码坐实在 Ethan 机器上段错误（464 摘除）；465 实机点
    /// 「去开启」走的正是本函数，进程又消失一次——同构嫌疑面整体移除，不再
    /// 在请求路径上留任何手拼字典构造。返回 +1 引用，调用方用完 CFRelease；
    /// 构造失败返回 null。单独成函数是为 CI 集成测试把「构造+释放」与
    /// 「真调 prompt」分开反复验证（构造正是旧实现出事的那一步）。
    pub fn ax_prompt_options_dict() -> *const c_void {
        unsafe {
            let keys: [*const c_void; 1] = [kAXTrustedCheckOptionPrompt];
            let values: [*const c_void; 1] = [kCFBooleanTrue];
            if keys[0].is_null() || values[0].is_null() {
                return std::ptr::null();
            }
            CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks as *const _ as *const c_void,
                &kCFTypeDictionaryValueCallBacks as *const _ as *const c_void,
            )
        }
    }

    /// CI 探针用：构造 prompt 选项字典并立刻释放，返回是否构造成功。
    pub fn ax_prompt_dict_roundtrip() -> bool {
        let dict = ax_prompt_options_dict();
        if dict.is_null() {
            return false;
        }
        unsafe { CFRelease(dict) };
        true
    }

    pub fn ax_trusted_with_prompt() -> bool {
        unsafe {
            let dict = ax_prompt_options_dict();
            if dict.is_null() {
                return AXIsProcessTrusted();
            }
            let trusted = AXIsProcessTrustedWithOptions(dict);
            CFRelease(dict);
            trusted
        }
    }

    pub fn screen_ok() -> bool {
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    pub fn screen_request() -> bool {
        unsafe { CGRequestScreenCaptureAccess() }
    }

    // ---- 鼠标与键盘 ----

    pub fn mouse_location() -> (f64, f64) {
        unsafe {
            let ev = CGEventCreate(std::ptr::null());
            if ev.is_null() {
                return (0.0, 0.0);
            }
            let p = CGEventGetLocation(ev);
            CFRelease(ev as *const c_void);
            (p.x, p.y)
        }
    }

    const FLAG_COMMAND: u64 = 0x0010_0000; // kCGEventFlagMaskCommand
    const KEY_COMMAND: u16 = 55;
    const KEY_C: u16 = 8; // kVK_ANSI_C
    const KEY_V: u16 = 9; // kVK_ANSI_V

    unsafe fn post_key(keycode: u16, keydown: bool, flags: u64) {
        let ev = CGEventCreateKeyboardEvent(std::ptr::null(), keycode, keydown);
        if ev.is_null() {
            return;
        }
        if flags != 0 {
            CGEventSetFlags(ev, flags);
        }
        CGEventPost(0, ev); // kCGHIDEventTap
        CFRelease(ev as *const c_void);
    }

    fn send_combo(keycode: u16) {
        unsafe {
            post_key(KEY_COMMAND, true, FLAG_COMMAND);
            post_key(keycode, true, FLAG_COMMAND);
            post_key(keycode, false, FLAG_COMMAND);
            post_key(KEY_COMMAND, false, 0);
        }
    }

    pub fn send_cmd_v() {
        send_combo(KEY_V);
    }

    const KEY_RETURN: u16 = 36; // kVK_Return

    /// 回车（自动发送用）：无修饰键的按下/抬起
    pub fn send_return_key() {
        unsafe {
            post_key(KEY_RETURN, true, 0);
            post_key(KEY_RETURN, false, 0);
        }
    }

    // ---- 剪贴板（走系统 pbcopy/pbpaste，与现有 osascript 用法同风格） ----

    fn clipboard_read() -> Option<String> {
        let out = Command::new("pbpaste").output().ok()?;
        if !out.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    }

    pub fn clipboard_write(text: &str) -> Result<(), String> {
        use std::io::Write;
        let mut child = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("写入剪贴板失败：{e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(text.as_bytes())
                .map_err(|e| format!("写入剪贴板失败：{e}"))?;
        }
        let _ = child.wait();
        Ok(())
    }

    /// 模拟复制取选区：哨兵串 + 轮询变化；超时恢复原剪贴板并报错。
    pub fn grab_selection() -> Result<String, String> {
        let saved = clipboard_read();
        let sentinel = format!(
            "__acm_tr_{}__",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );
        clipboard_write(&sentinel)?;
        send_combo(KEY_C);
        let deadline = Instant::now() + Duration::from_millis(600);
        let mut found: Option<String> = None;
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(40));
            match clipboard_read() {
                Some(cur) if cur != sentinel && !cur.is_empty() => {
                    found = Some(cur);
                    break;
                }
                _ => {}
            }
        }
        match found {
            Some(text) => Ok(text),
            None => {
                // 没取到：把用户原来的剪贴板还回去，不留哨兵串污染
                if let Some(orig) = saved {
                    let _ = clipboard_write(&orig);
                }
                Err("没有取到选中文本：请先在其他应用里选中文字再按快捷键；若已选中，可能是当前应用不响应模拟复制".to_string())
            }
        }
    }

    // ---- Agent 桌面型自动送达（v0.1.509） ----
    // 目标应用识别：NSWorkspace.runningApplications 里按 bundle id / 显示名 /
    // .app 文件名三路匹配（注册表里多数桌面 Agent 没登记 bundle id，靠后两路兜底）。

    pub struct TargetProbe {
        pub running: bool,
        pub pid: i32,
        pub bundle_id: String,
        pub has_window: bool,
        pub is_frontmost: bool,
        pub frontmost_name: String,
        pub frontmost_bundle_id: String,
    }

    unsafe fn ns_str(obj: Id, sel_name: &str) -> String {
        if obj.is_null() {
            return String::new();
        }
        let v = msg_id(obj, sel(sel_name));
        ns_utf8(v).unwrap_or_default()
    }

    /// 在 runningApplications 里找目标应用对象（找不到返回 null）
    unsafe fn find_target_app(app_names: &[String], bundle_ids: &[String]) -> Id {
        let ws_cls = class("NSWorkspace");
        if ws_cls.is_null() {
            return std::ptr::null_mut();
        }
        let ws = msg_id(ws_cls, sel("sharedWorkspace"));
        if ws.is_null() {
            return std::ptr::null_mut();
        }
        let apps = msg_id(ws, sel("runningApplications"));
        if apps.is_null() {
            return std::ptr::null_mut();
        }
        let n = msg_usize(apps, sel("count"));
        for i in 0..n {
            let app = msg_id_usize(apps, sel("objectAtIndex:"), i);
            if app.is_null() {
                continue;
            }
            let bid = ns_str(app, "bundleIdentifier");
            if !bid.is_empty() && bundle_ids.iter().any(|b| b == &bid) {
                return app;
            }
            let name = ns_str(app, "localizedName");
            if !name.is_empty() && app_names.iter().any(|a| a == &name) {
                return app;
            }
            // .app 文件名（不带扩展名）：与 agent_app_path 的 /Applications/<name>.app 口径一致
            let url = msg_id(app, sel("bundleURL"));
            if !url.is_null() {
                let path = ns_utf8(msg_id(url, sel("path"))).unwrap_or_default();
                let stem = path.rsplit('/').next().unwrap_or("").trim_end_matches(".app");
                if !stem.is_empty() && app_names.iter().any(|a| a == stem) {
                    return app;
                }
            }
        }
        std::ptr::null_mut()
    }

    unsafe fn frontmost_app_obj() -> Id {
        let ws_cls = class("NSWorkspace");
        if ws_cls.is_null() {
            return std::ptr::null_mut();
        }
        let ws = msg_id(ws_cls, sel("sharedWorkspace"));
        if ws.is_null() {
            return std::ptr::null_mut();
        }
        msg_id(ws, sel("frontmostApplication"))
    }

    /// 目标 PID 名下有没有「普通层 + 尺寸像样」的可见窗口：
    /// DSH 这类冷启动先有进程、后有窗口，只看进程会把任务粘进虚空。
    unsafe fn pid_has_real_window(pid: i32) -> bool {
        if pid <= 0 {
            return false;
        }
        // kCGWindowListOptionOnScreenOnly(1) | kCGWindowListExcludeDesktopElements(16)
        let arr = CGWindowListCopyWindowInfo(0x1 | 0x10, 0);
        if arr.is_null() {
            return false;
        }
        let mut found = false;
        let n = CFArrayGetCount(arr);
        for i in 0..n {
            let dict = CFArrayGetValueAtIndex(arr, i);
            if dict.is_null() {
                continue;
            }
            if dict_i32(dict, "kCGWindowOwnerPID") != Some(pid) {
                continue;
            }
            if dict_i32(dict, "kCGWindowLayer") != Some(0) {
                continue;
            }
            let bounds_key = cf_key("kCGWindowBounds");
            if bounds_key.is_null() {
                continue;
            }
            let bounds = CFDictionaryGetValue(dict, bounds_key);
            CFRelease(bounds_key);
            if bounds.is_null() {
                continue;
            }
            let w = dict_f64(bounds, "Width").unwrap_or(0.0);
            let h = dict_f64(bounds, "Height").unwrap_or(0.0);
            if w >= 200.0 && h >= 100.0 {
                found = true;
                break;
            }
        }
        CFRelease(arr);
        found
    }

    pub fn probe_target_app(app_names: &[String], bundle_ids: &[String]) -> TargetProbe {
        unsafe {
            let pool = objc_autoreleasePoolPush();
            let front = frontmost_app_obj();
            let frontmost_name = ns_str(front, "localizedName");
            let frontmost_bundle_id = ns_str(front, "bundleIdentifier");
            let front_pid = if front.is_null() { 0 } else { msg_i32(front, sel("processIdentifier")) };
            let target = find_target_app(app_names, bundle_ids);
            let probe = if target.is_null() {
                TargetProbe {
                    running: false, pid: 0, bundle_id: String::new(), has_window: false,
                    is_frontmost: false, frontmost_name, frontmost_bundle_id,
                }
            } else {
                let pid = msg_i32(target, sel("processIdentifier"));
                TargetProbe {
                    running: true,
                    pid,
                    bundle_id: ns_str(target, "bundleIdentifier"),
                    has_window: pid_has_real_window(pid),
                    is_frontmost: pid > 0 && pid == front_pid,
                    frontmost_name,
                    frontmost_bundle_id,
                }
            };
            objc_autoreleasePoolPop(pool);
            probe
        }
    }

    pub fn activate_target_app(app_names: &[String], bundle_ids: &[String]) -> bool {
        unsafe {
            let pool = objc_autoreleasePoolPush();
            let target = find_target_app(app_names, bundle_ids);
            let ok = if target.is_null() {
                false
            } else {
                // NSApplicationActivateIgnoringOtherApps = 2
                msg_bool_usize(target, sel("activateWithOptions:"), 2)
            };
            objc_autoreleasePoolPop(pool);
            ok
        }
    }

    // ---- 粘贴前焦点确认（v0.1.509，Ethan 22:38 在 508 上实机录屏坐实） ----
    // DSH 被打开后输入框不自动获焦：焦点不在可编辑元素上时 ⌘V 会粘空或落到
    // 别处。流程：读目标应用焦点元素 → 已是可编辑文本元素直接过；否则遍历
    // 前台窗口 AX 树找主文本输入（优先窗口下半部、面积最大），AXFocused
    // 设焦后复读确认；确认不了就如实回落，绝不盲粘。

    /// 复制一个 AX 属性值（+1 引用，调用方负责 CFRelease）；失败/无值返回 null
    unsafe fn ax_copy_attr(el: *const c_void, name: &str) -> *const c_void {
        if el.is_null() {
            return std::ptr::null();
        }
        let key = cf_key(name);
        if key.is_null() {
            return std::ptr::null();
        }
        let mut value: *const c_void = std::ptr::null();
        let err = AXUIElementCopyAttributeValue(el, key, &mut value);
        CFRelease(key);
        if err != 0 || value.is_null() {
            return std::ptr::null();
        }
        value
    }

    unsafe fn cf_string_value(cf: *const c_void) -> String {
        if cf.is_null() {
            return String::new();
        }
        let len = CFStringGetLength(cf);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u8; (len as usize) * 4 + 2];
        if CFStringGetCString(cf, buf.as_mut_ptr() as *mut c_char, buf.len() as isize, 0x0800_0100) {
            let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
            String::from_utf8_lossy(&buf[..end]).into_owned()
        } else {
            String::new()
        }
    }

    unsafe fn ax_role(el: *const c_void) -> String {
        let v = ax_copy_attr(el, "AXRole");
        let s = cf_string_value(v);
        if !v.is_null() {
            CFRelease(v);
        }
        s
    }

    /// 可编辑文本元素：聊天输入框在原生与 Web 壳应用里基本是这两类角色
    unsafe fn ax_is_editable_text(el: *const c_void) -> bool {
        if el.is_null() {
            return false;
        }
        matches!(ax_role(el).as_str(), "AXTextArea" | "AXTextField")
    }

    /// 元素框（屏幕坐标）：AXPosition/AXSize 都是 AXValue，取不到返回 None
    unsafe fn ax_frame(el: *const c_void) -> Option<(f64, f64, f64, f64)> {
        let pos_ref = ax_copy_attr(el, "AXPosition");
        let size_ref = ax_copy_attr(el, "AXSize");
        let mut out = None;
        if !pos_ref.is_null() && !size_ref.is_null() {
            let mut pt = CGPointF::default();
            let mut sz = CGSizeF::default();
            // kAXValueTypeCGPoint = 1，kAXValueTypeCGSize = 2
            let ok_p = AXValueGetValue(pos_ref, 1, &mut pt as *mut CGPointF as *mut c_void);
            let ok_s = AXValueGetValue(size_ref, 2, &mut sz as *mut CGSizeF as *mut c_void);
            if ok_p && ok_s && sz.width > 0.0 && sz.height > 0.0 {
                out = Some((pt.x, pt.y, sz.width, sz.height));
            }
        }
        if !pos_ref.is_null() {
            CFRelease(pos_ref);
        }
        if !size_ref.is_null() {
            CFRelease(size_ref);
        }
        out
    }

    /// 在窗口 AX 树里找主文本输入：遍历带节点/深度双上限防病态树，候选先比
    /// 「位于窗口下半部」再比面积。返回 +1 引用的元素（调用方 CFRelease）。
    unsafe fn ax_find_main_input(win: *const c_void) -> *const c_void {
        let win_frame = ax_frame(win);
        let mut held_arrays: Vec<*const c_void> = Vec::new();
        let mut best: *const c_void = std::ptr::null();
        let mut best_key = (false, 0.0f64); // (在窗口下半部, 面积)
        let mut queue: Vec<(*const c_void, usize)> = vec![(win, 0)];
        let mut visited = 0usize;
        while let Some((el, depth)) = queue.pop() {
            if el.is_null() || visited >= 4000 {
                continue;
            }
            visited += 1;
            if !std::ptr::eq(el, win) && ax_is_editable_text(el) {
                let (lower, area) = match ax_frame(el) {
                    Some((_, y, w, h)) => {
                        let lower = match win_frame {
                            Some((_, wy, _, wh)) => (y + h / 2.0) > (wy + wh / 2.0),
                            None => false,
                        };
                        (lower, w * h)
                    }
                    None => (false, 0.0),
                };
                if best.is_null() || (lower, area) > best_key {
                    best = el;
                    best_key = (lower, area);
                }
            }
            if depth < 40 {
                let children = ax_copy_attr(el, "AXChildren");
                if !children.is_null() {
                    held_arrays.push(children);
                    let n = CFArrayGetCount(children);
                    for i in 0..n {
                        let child = CFArrayGetValueAtIndex(children, i);
                        if !child.is_null() {
                            queue.push((child, depth + 1));
                        }
                    }
                }
            }
        }
        let result = if best.is_null() { std::ptr::null() } else { CFRetain(best) };
        for arr in held_arrays {
            CFRelease(arr);
        }
        result
    }

    /// 确认键盘焦点落在目标应用的可编辑文本元素上（粘贴前最后一道闸）：
    /// 已聚焦可编辑元素直接过；否则定位主输入 → AXFocused 设焦 → 复读确认。
    /// 找不到 / 设不上 / 确认不了都返回 false，调用方走「没能定位到输入框」回落。
    unsafe fn ax_ensure_input_focused(pid: i32) -> bool {
        if pid <= 0 {
            return false;
        }
        let app_el = AXUIElementCreateApplication(pid);
        if app_el.is_null() {
            return false;
        }
        let focused = ax_copy_attr(app_el, "AXFocusedUIElement");
        let already = ax_is_editable_text(focused);
        if !focused.is_null() {
            CFRelease(focused);
        }
        if already {
            CFRelease(app_el as *const c_void);
            return true;
        }
        let mut win = ax_copy_attr(app_el, "AXFocusedWindow");
        if win.is_null() {
            // 个别应用不给焦点窗口：退回窗口列表第一项
            let wins = ax_copy_attr(app_el, "AXWindows");
            if !wins.is_null() {
                if CFArrayGetCount(wins) > 0 {
                    let first = CFArrayGetValueAtIndex(wins, 0);
                    if !first.is_null() {
                        win = CFRetain(first);
                    }
                }
                CFRelease(wins);
            }
        }
        if win.is_null() {
            CFRelease(app_el as *const c_void);
            return false;
        }
        let candidate = ax_find_main_input(win);
        CFRelease(win);
        if candidate.is_null() {
            CFRelease(app_el as *const c_void);
            return false;
        }
        let key = cf_key("AXFocused");
        let mut ok = false;
        if !key.is_null() {
            let err = AXUIElementSetAttributeValue(candidate, key, kCFBooleanTrue);
            CFRelease(key);
            if err == 0 {
                // 复读焦点：必须是刚设焦的元素本身，或至少仍落在可编辑元素上
                let now_focused = ax_copy_attr(app_el, "AXFocusedUIElement");
                if !now_focused.is_null() {
                    ok = CFEqual(now_focused, candidate) || ax_is_editable_text(now_focused);
                    CFRelease(now_focused);
                }
            }
        }
        CFRelease(candidate);
        CFRelease(app_el as *const c_void);
        ok
    }

    pub enum PasteOutcome {
        Pasted,
        Sent,
        Mismatch(String),
        NoPermission,
        ClipboardFailed,
        NoInput,
    }

    /// 原子送达：验权限 → 验前台是目标应用 → 焦点确认（焦点不在可编辑输入上
    /// 就定位主输入设焦并复读确认，确认不了回落 NoInput）→ 写剪贴板 → 合成
    /// ⌘V →（auto_send 时 600ms 后复验前台仍是目标才合成回车）。校验与按键
    /// 在同一次调用里完成，不给别的窗口抢焦点的空当；任何一步不符如实返回，
    /// 绝不盲粘盲发。
    pub fn paste_deliver(app_names: &[String], bundle_ids: &[String], text: &str, auto_send: bool) -> PasteOutcome {
        if !ax_trusted() {
            return PasteOutcome::NoPermission;
        }
        let probe = probe_target_app(app_names, bundle_ids);
        if !probe.is_frontmost {
            return PasteOutcome::Mismatch(probe.frontmost_name.clone());
        }
        // 焦点确认：DSH 打开后输入框不自动获焦（Ethan 22:38 录屏坐实），焦点
        // 不在文本框时 ⌘V 会粘空/粘错。定位不到可编辑输入就如实回落——任务已
        // 在剪贴板里，用户手动点一下输入框再 ⌘V 即可。
        let focus_ok = unsafe { ax_ensure_input_focused(probe.pid) };
        if !focus_ok {
            return PasteOutcome::NoInput;
        }
        if clipboard_write(text).is_err() {
            return PasteOutcome::ClipboardFailed;
        }
        send_cmd_v();
        if auto_send {
            std::thread::sleep(Duration::from_millis(600));
            let again = probe_target_app(app_names, bundle_ids);
            if again.is_frontmost {
                send_return_key();
                return PasteOutcome::Sent;
            }
            // 粘进去了但前台被切走：不盲发回车，停在已粘贴等人确认发送
            return PasteOutcome::Pasted;
        }
        PasteOutcome::Pasted
    }

    // ---- 全屏检测（设置项：在全屏应用中禁用快捷键） ----

    unsafe fn cf_key(name: &str) -> *const c_void {
        let c = CString::new(name).unwrap_or_default();
        CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), 0x0800_0100) // kCFStringEncodingUTF8
    }

    unsafe fn dict_i32(dict: *const c_void, key_name: &str) -> Option<i32> {
        let key = cf_key(key_name);
        if key.is_null() {
            return None;
        }
        let v = CFDictionaryGetValue(dict, key);
        CFRelease(key);
        if v.is_null() {
            return None;
        }
        let mut out: i32 = 0;
        // kCFNumberSInt32Type = 3
        if CFNumberGetValue(v, 3, &mut out as *mut i32 as *mut c_void) {
            Some(out)
        } else {
            None
        }
    }

    unsafe fn dict_f64(dict: *const c_void, key_name: &str) -> Option<f64> {
        let key = cf_key(key_name);
        if key.is_null() {
            return None;
        }
        let v = CFDictionaryGetValue(dict, key);
        CFRelease(key);
        if v.is_null() {
            return None;
        }
        let mut out: f64 = 0.0;
        // kCFNumberDoubleType = 13
        if CFNumberGetValue(v, 13, &mut out as *mut f64 as *mut c_void) {
            Some(out)
        } else {
            None
        }
    }

    pub fn frontmost_app_fullscreen() -> bool {
        unsafe {
            let disp = CGDisplayBounds(CGMainDisplayID());
            // kCGWindowListOptionOnScreenOnly(1) | kCGWindowListExcludeDesktopElements(16)
            let arr = CGWindowListCopyWindowInfo(0x1 | 0x10, 0);
            if arr.is_null() {
                return false;
            }
            let mut result = false;
            let n = CFArrayGetCount(arr);
            for i in 0..n {
                let dict = CFArrayGetValueAtIndex(arr, i);
                if dict.is_null() {
                    continue;
                }
                if dict_i32(dict, "kCGWindowLayer") != Some(0) {
                    continue;
                }
                // 窗口列表按前后排序：第一个 layer 0 窗口即最前面的普通窗口
                let bounds_key = cf_key("kCGWindowBounds");
                if !bounds_key.is_null() {
                    let bounds = CFDictionaryGetValue(dict, bounds_key);
                    CFRelease(bounds_key);
                    if !bounds.is_null() {
                        let w = dict_f64(bounds, "Width").unwrap_or(0.0);
                        let h = dict_f64(bounds, "Height").unwrap_or(0.0);
                        result = w >= disp.size.width - 2.0 && h >= disp.size.height - 2.0;
                    }
                }
                break;
            }
            CFRelease(arr);
            result
        }
    }

    // ---- 双击监听（轮询鼠标左键状态，无需事件 tap） ----

    static DC_ENABLED: AtomicBool = AtomicBool::new(false);
    static DC_STARTED: AtomicBool = AtomicBool::new(false);

    pub fn set_double_click_enabled(on: bool) {
        DC_ENABLED.store(on, Ordering::SeqCst);
    }

    pub fn ensure_double_click_thread(app: tauri::AppHandle) {
        if DC_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(move || {
            super::diag("dc-thread-start", "polling-loop-entered");
            let mut last_down: Option<(Instant, f64, f64)> = None;
            let mut was_down = false;
            loop {
                std::thread::sleep(Duration::from_millis(15));
                if !DC_ENABLED.load(Ordering::SeqCst) {
                    was_down = false;
                    last_down = None;
                    continue;
                }
                // kCGEventSourceStateHIDSystemState = 1, kCGMouseButtonLeft = 0
                let down = unsafe { CGEventSourceButtonState(1, 0) };
                if down && !was_down {
                    let (mx, my) = mouse_location();
                    let now = Instant::now();
                    let is_double = match last_down {
                        Some((t, lx, ly)) => {
                            now.duration_since(t) < Duration::from_millis(450)
                                && (mx - lx).abs() < 8.0
                                && (my - ly).abs() < 8.0
                        }
                        None => false,
                    };
                    if is_double {
                        last_down = None;
                        let app2 = app.clone();
                        std::thread::spawn(move || {
                            // 等双击选词在目标应用里生效后再触发取词
                            std::thread::sleep(Duration::from_millis(280));
                            if !DC_ENABLED.load(Ordering::SeqCst) {
                                return;
                            }
                            if super::fullscreen_guard() {
                                return;
                            }
                            super::emit_to_main(
                                &app2,
                                "translator-hotkey",
                                serde_json::json!({ "action": "selection" }),
                            );
                        });
                    } else {
                        last_down = Some((now, mx, my));
                    }
                }
                was_down = down;
            }
        });
    }

    pub fn clipboard_read_pub() -> Option<String> {
        clipboard_read()
    }

    // ---- 截图 + Vision OCR ----
    // v0.1.451 起两者分工：capture_shot 只负责截图（留在主进程，screencapture 是
    // 外部命令）；vision_ocr_path 只在 --acm-ocr 子进程里被调用（见 run_ocr_cli；
    // v0.1.468 起 CI 集成测试 t08 经 ffi_probe::ocr_png 调同一入口做真跑验收），
    // 主进程不再碰 Vision FFI——440 实机它曾把主进程带崩。

    pub fn capture_shot(x: f64, y: f64, w: f64, h: f64) -> Result<std::path::PathBuf, String> {
        let path = std::env::temp_dir().join(format!(
            "acm-translator-{}-{}.png",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let region = format!("{},{},{},{}", x as i64, y as i64, w as i64, h as i64);
        let out = Command::new("screencapture")
            .args(["-R", &region, "-x", "-t", "png"])
            .arg(&path)
            .output()
            .map_err(|e| format!("截图失败：{e}"))?;
        if !out.status.success() || !path.exists() {
            return Err("截图失败：请确认已授予录屏权限（系统设置 → 隐私与安全性 → 录屏与系统录音）".to_string());
        }
        Ok(path)
    }

    pub fn vision_ocr_path(png_path: &std::path::Path) -> Result<String, String> {
        vision_ocr(png_path, super::OcrTier::Accurate)
    }

    pub fn vision_ocr_path_tier(png_path: &std::path::Path, tier: super::OcrTier) -> Result<String, String> {
        vision_ocr(png_path, tier)
    }

    /// v0.1.468 改法（根因见 vision_ocr_inner 头注释）：Vision 调用搬到
    /// worker 线程真跑，调用线程不阻塞在 perform 上，而是泵自己的 runloop
    /// 等结果——子进程里调用线程就是主线程，泵 runloop 的同时会处理
    /// libdispatch 主队列，Vision 内部若有往主队列派活再同步等的步骤也不
    /// 再死锁。autorelease pool 随 worker 线程建/销（pool 是线程局部的）。
    fn vision_ocr(png_path: &std::path::Path, tier: super::OcrTier) -> Result<String, String> {
        let path = png_path.to_path_buf();
        let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
        std::thread::spawn(move || {
            let r = unsafe {
                let pool = objc_autoreleasePoolPush();
                let r = vision_ocr_inner(&path, tier);
                objc_autoreleasePoolPop(pool);
                r
            };
            let _ = tx.send(r);
        });
        loop {
            match rx.try_recv() {
                Ok(r) => return r,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    return Err("本地 OCR 识别失败：识别线程意外结束，请重试".to_string());
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    // 在当前线程 runloop 里等一小片（50ms）：无源时到期返回，
                    // 有主队列工作时顺带把它办了，再回头看 worker 结果。
                    unsafe {
                        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, true);
                    }
                }
            }
        }
    }

    /// v0.1.468 OCR 核心重写。旧实现（451 起）在子进程主线程上一串手拼
    /// objc_msgSend：NSData dataWithContentsOfFile 解码 → 类方法
    /// supportedRecognitionLanguagesForTextRequestRevision:error: 查语言 →
    /// initWithData 建 handler → performRequests。Ethan 实机 464（25s）与
    /// 465（30s）两次都在 ocr-child-start 之后整段无下文、被父进程超时
    /// 强杀，这条路径上 OCR 从未成功过一次，与图片内容无关（44×44、5.6KB
    /// 的小图同样挂满）。新实现按最标准同步路径重写，三段各落一条面包屑
    /// （ocr-child-img / ocr-child-req / ocr-child-perform），卡哪段一目了然：
    /// 1) 解码走纯 C 的 ImageIO：fs 读字节 → CFData → CGImageSource →
    ///    CGImage，不再经 NSData/ObjC；
    /// 2) 识别语言直接设固定列表（zh-Hans/zh-Hant/en-US，macOS 11+ 的
    ///    revision 2 全部支持），删掉 supportedRecognitionLanguages 类方法
    ///    查询——该调用内部要拉起识别引擎资源，是同步阻塞的黑盒；
    /// 3) handler 改 initWithCGImage:options:，perform 仍是官方同步
    ///    performRequests:error:（无 completion block 可拼），且由
    ///    vision_ocr 的 worker 线程承载、调用线程泵 runloop 等待，
    ///    perform 内部若往主队列派活不再死锁。
    unsafe fn vision_ocr_inner(png_path: &std::path::Path, tier: super::OcrTier) -> Result<String, String> {
        let req_cls = class("VNRecognizeTextRequest");
        let handler_cls = class("VNImageRequestHandler");
        let arr_cls = class("NSArray");
        if req_cls.is_null() || handler_cls.is_null() || arr_cls.is_null() {
            return Err("系统 Vision 框架不可用（需要 macOS 10.15 以上）".to_string());
        }
        // 1) 解码：纯 C 的 ImageIO 链
        let bytes = std::fs::read(png_path).map_err(|e| format!("读取截图文件失败：{e}"))?;
        let cf_data = CFDataCreate(std::ptr::null(), bytes.as_ptr(), bytes.len() as isize);
        if cf_data.is_null() {
            return Err("读取截图文件失败".to_string());
        }
        let source = CGImageSourceCreateWithData(cf_data, std::ptr::null());
        if source.is_null() {
            CFRelease(cf_data);
            return Err("读取截图文件失败".to_string());
        }
        let image = CGImageSourceCreateImageAtIndex(source, 0, std::ptr::null());
        CFRelease(source as *const c_void);
        CFRelease(cf_data);
        if image.is_null() {
            return Err("截图解码失败：不是有效的 PNG 图片".to_string());
        }
        super::diag(
            "ocr-child-img",
            &format!("{}x{}", CGImageGetWidth(image), CGImageGetHeight(image)),
        );
        // 2) 请求与 handler 就绪
        let req = msg_id(msg_id(req_cls, sel("alloc")), sel("init"));
        if req.is_null() {
            CGImageRelease(image);
            return Err("创建 OCR 请求失败".to_string());
        }
        // VNRecognitionLevel：Accurate=0（+语言校正）/ Fast=1（关校正，
        // v0.1.578 双档：Accurate 在 Ethan 机上 perform 挂死时降 Fast 出字）
        msg_void_i64(req, sel("setRecognitionLevel:"), tier.level());
        msg_void_bool(req, sel("setUsesLanguageCorrection:"), tier.language_correction());
        let lang_names = ["zh-Hans", "zh-Hant", "en-US"];
        let lang_ptrs: Vec<Id> = lang_names.iter().map(|s| ns_string(s)).collect();
        let lang_arr = msg_arr_objs(arr_cls, sel("arrayWithObjects:count:"), lang_ptrs.as_ptr(), lang_ptrs.len());
        if !lang_arr.is_null() {
            msg_void_id(req, sel("setRecognitionLanguages:"), lang_arr);
        }
        let handler = msg_id_id_id(msg_id(handler_cls, sel("alloc")), sel("initWithCGImage:options:"), image, std::ptr::null_mut());
        if handler.is_null() {
            msg_void(req, sel("release"));
            CGImageRelease(image);
            return Err("创建 OCR 处理器失败".to_string());
        }
        super::diag("ocr-child-req", &format!("ready tier={}", tier.label()));
        // 3) 同步 perform（官方同步 API，无 block），读 results 的 topCandidates
        let req_arr = msg_id_id(arr_cls, sel("arrayWithObject:"), req);
        let mut err: Id = std::ptr::null_mut();
        let ok = msg_perform(handler, sel("performRequests:error:"), req_arr, &mut err);
        if !ok {
            let detail = if !err.is_null() {
                let desc = msg_id(err, sel("localizedDescription"));
                ns_utf8(desc).unwrap_or_default()
            } else {
                String::new()
            };
            super::diag("ocr-child-perform", &format!("ok=false err={detail}"));
            msg_void(req, sel("release"));
            msg_void(handler, sel("release"));
            CGImageRelease(image);
            return Err(if detail.is_empty() {
                "本地 OCR 识别失败".to_string()
            } else {
                format!("本地 OCR 识别失败：{detail}")
            });
        }
        let results = msg_id(req, sel("results"));
        let mut lines: Vec<String> = Vec::new();
        if !results.is_null() {
            let n = msg_usize(results, sel("count"));
            for i in 0..n {
                let obs = msg_id_usize(results, sel("objectAtIndex:"), i);
                if obs.is_null() {
                    continue;
                }
                let cands = msg_id_usize(obs, sel("topCandidates:"), 1);
                if cands.is_null() || msg_usize(cands, sel("count")) == 0 {
                    continue;
                }
                let cand = msg_id_usize(cands, sel("objectAtIndex:"), 0);
                if cand.is_null() {
                    continue;
                }
                let s = msg_id(cand, sel("string"));
                if let Some(txt) = ns_utf8(s) {
                    if !txt.trim().is_empty() {
                        lines.push(txt);
                    }
                }
            }
        }
        let text = lines.join("\n");
        super::diag("ocr-child-perform", &format!("ok=true chars={}", text.chars().count()));
        msg_void(req, sel("release"));
        msg_void(handler, sel("release"));
        CGImageRelease(image);
        Ok(text)
    }
}

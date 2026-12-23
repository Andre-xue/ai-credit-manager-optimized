// v0.1.714 DUP-04 大文件拆分：桌面外壳（托盘、菜单栏迷你窗、快捷键、自启、登录窗）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ================= 桌面外壳：托盘常驻 / 菜单栏迷你窗 / 全局快捷键 / 开机自启 =================

pub(crate) const TRAY_ID: &str = "acm-tray";
/// App 壳自己管的快捷键（AI 助手 / 迷你窗）：shortcuts_apply 只注销这一批，
/// 不再 unregister_all——翻译助手（v0.1.440）等模块的快捷键分开管理、互不误伤。
pub(crate) static SHELL_SHORTCUTS: std::sync::Mutex<Vec<Shortcut>> = std::sync::Mutex::new(Vec::new());
pub(crate) const MINI_LABEL: &str = "mini";
/// 内嵌浏览器窗口标签：Epic 领取专用（v0.1.397）
pub(crate) const EPIC_BROWSER_LABEL: &str = "epic-browser";
/// 内嵌浏览器领取结果事件名（发给主窗口；与 src/core/epicBrowser.ts 的 EPIC_BROWSER_EVENT 一致）
pub(crate) const EPIC_BROWSER_EVENT: &str = "epic-browser-claim";

/// 内嵌浏览器自动领 Epic 免费游戏用的注入脚本（v0.1.397，实验性质）。
/// 只在 Epic 商店结账页（/store/purchase）运行：轮询找领取按钮并点它，
/// 结果写进 URL hash（#epic-claim=<结果>），open_epic_browser 的轮询线程
/// 读回后发事件给主窗口。按钮文案匹配与 TS 侧的说明对照，改一处要同步另一处
/// （TS 侧不直接复用这段 JS，只解析 hash，见 epicBrowser.ts）。
/// 故意不用远程 IPC 回传：Tauri 默认拦截远程域 invoke，开
/// dangerousRemoteDomainIpcAccess 会让 epicgames.com 的任意 JS 都能调命令。
pub(crate) const AUTO_CLAIM_JS: &str = r##"(function () {
  if (window.__epicAutoClaimInstalled) return;
  window.__epicAutoClaimInstalled = true;
  var POLL_MS = 1000;
  var TIMEOUT_MS = 120000;
  var AFTER_CLICK_MS = 45000;
  function setState(s) {
    try {
      history.replaceState(null, '', location.pathname + location.search + '#epic-claim=' + s);
    } catch (e) { /* 忽略 */ }
  }
  function isPurchasePage() {
    return /(^|\.)epicgames\.com$/.test(location.hostname) && location.pathname.indexOf('/store/purchase') !== -1;
  }
  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  function isClaimButton(el) {
    if (!el || el.disabled) return false;
    var t = (el.innerText || el.textContent || '').trim();
    if (!t) return false;
    return /place order|confirm order/i.test(t)
      || /^\s*get\s*$/i.test(t)
      || /领取|免费获取|免费领取|下单|提交订单|确认购买|确认下单|立即购买/.test(t);
  }
  function findClaimButton() {
    var els = document.querySelectorAll('button, [role="button"], a');
    for (var i = 0; i < els.length; i++) {
      if (visible(els[i]) && isClaimButton(els[i])) return els[i];
    }
    return null;
  }
  function isChallenge() {
    if (document.querySelector('iframe[src*="turnstile"], iframe[src*="captcha"], iframe[src*="challenge"]')) return true;
    var t = document.body ? document.body.innerText || '' : '';
    return /verify you are human|just a moment|attention required|人机验证|请验证你是人类/i.test(t);
  }
  function isLoginPage() {
    return location.pathname.indexOf('/login') !== -1
      || !!document.querySelector('form[action*="login"], input[type="password"]');
  }
  function isSuccess() {
    var t = document.body ? document.body.innerText || '' : '';
    return /thank you for your order|order confirmed|order placed|感谢您的订|订单已确认|已领取|领取成功|successfully claimed/i.test(t)
      || /confirmation|thank-you/i.test(location.pathname + location.search);
  }
  var start = Date.now();
  var clickedAt = 0;
  var timer = setInterval(function () {
    if (!isPurchasePage() && !isLoginPage()) return;
    if (isLoginPage()) { setState('login'); clearInterval(timer); return; }
    if (isChallenge()) { setState('challenge'); clearInterval(timer); return; }
    if (isSuccess()) { setState('claimed'); clearInterval(timer); return; }
    if (clickedAt) {
      if (Date.now() - clickedAt > AFTER_CLICK_MS) { clearInterval(timer); }
      return;
    }
    var btn = findClaimButton();
    if (btn) {
      try { btn.click(); } catch (e) { /* 忽略 */ }
      clickedAt = Date.now();
      setState('clicked');
      return;
    }
    if (Date.now() - start > TIMEOUT_MS) { setState('needs-manual'); clearInterval(timer); }
  }, POLL_MS);
})();"##;

/// 在内嵌浏览器窗口打开 Epic 结账页并尝试自动领取（v0.1.397，实验性质）。
/// 窗口用系统 webview（macOS WKWebView），Cookie 走默认数据存储、跨重启保留：
/// 用户在窗口内登录一次 Epic，以后打开结账页就是已登录态。自动领取靠注入
/// AUTO_CLAIM_JS 点领取按钮；结果经 URL hash 回传，轮询线程发事件给主窗口。
/// Epic/Cloudflare 反自动化检测可能拦住内嵌浏览器，届时事件报 challenge /
/// login / needs-manual / timeout，前端回落到 396 的手动兜底（系统浏览器
/// 直开结账页），绝不静默失败。只允许打开 epicgames.com 的 https 链接。
#[tauri::command]
pub(crate) fn open_epic_browser(app: tauri::AppHandle, url: String, title: String) -> Result<String, String> {
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接含非法字符".into());
    }
    let parsed: tauri::Url = url.parse().map_err(|_| "链接格式不正确".to_string())?;
    if parsed.scheme() != "https" {
        return Err("只允许 https 链接".into());
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "epicgames.com" && !host.ends_with(".epicgames.com") {
        return Err("内嵌浏览器只打开 Epic 商店页面".into());
    }
    if let Some(w) = app.get_webview_window(EPIC_BROWSER_LABEL) {
        let _ = w.set_focus();
        let js = format!("window.location.href = {};", serde_json::to_string(&url).unwrap_or_default());
        let _ = w.eval(js);
        return Ok("focused".into());
    }
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        EPIC_BROWSER_LABEL,
        tauri::WebviewUrl::External(parsed),
    )
    .title("Epic 领取 · AI 魔方")
    .inner_size(1120.0, 780.0)
    .build()
    .map_err(|e| format!("打开内嵌浏览器失败：{e}"))?;
    let _ = win.set_focus();
    // 轮询线程：给结账页注入自动领取脚本，并把 URL hash 里的结果发事件给主窗口。
    // 每 2 秒一轮、最多约 200 秒；窗口被用户关了就静默结束。
    let handle = app.clone();
    let checkout_url = url.clone();
    let game_title = title.clone();
    std::thread::spawn(move || {
        let mut injected_for = String::new();
        let mut clicked_reported = false;
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let Some(w) = handle.get_webview_window(EPIC_BROWSER_LABEL) else {
                return;
            };
            // 注意：WebviewWindow::url() 返回 Result<Url>（本版 Tauri），不是 Url
            let Ok(cur) = w.url() else { continue; };
            let cur_str = cur.as_str().to_string();
            // 登录页：内嵌浏览器里没登录 Epic，用户需在窗口内登录
            if cur.path().contains("/login") {
                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                    "outcome": "login", "title": game_title, "checkoutUrl": checkout_url,
                }));
                return;
            }
            // 下单后跳到确认页：算领取成功
            if clicked_reported && (cur.path().contains("confirmation") || cur.path().contains("thank-you")) {
                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                    "outcome": "claimed", "title": game_title, "checkoutUrl": checkout_url,
                }));
                return;
            }
            // 注入脚本写进 hash 的结果
            if let Some(frag) = cur.fragment() {
                if let Some(state) = frag.strip_prefix("epic-claim=") {
                    match state {
                        "claimed" | "challenge" | "login" | "needs-manual" => {
                            let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                                "outcome": state, "title": game_title, "checkoutUrl": checkout_url,
                            }));
                            return;
                        }
                        "clicked" => {
                            if !clicked_reported {
                                clicked_reported = true;
                                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                                    "outcome": "clicked", "title": game_title, "checkoutUrl": checkout_url,
                                }));
                            }
                        }
                        _ => {}
                    }
                }
            }
            // 结账页：注入一次自动领取脚本（换了 URL 就再注入一次）
            if cur.path().contains("/store/purchase") && injected_for != cur_str {
                let _ = w.eval(AUTO_CLAIM_JS);
                injected_for = cur_str;
            }
        }
        // 200 秒还没等到终端结果
        let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
            "outcome": "timeout", "title": game_title, "checkoutUrl": checkout_url,
        }));
    });
    Ok("opened".into())
}


/// 签到一键登录抓凭据（v0.1.637）：无痕内嵌窗口开平台官方登录页，用户自己
/// 输账号密码，轮询 cookies_for_url（含 HttpOnly），目标 cookie 出现后只把
/// 凭据经事件发给主窗口并关窗。平台配置硬编码在此（域名白名单），前端只传
/// 平台 id，不能借此开任意站点/读任意 cookie。凭据不写日志。
pub(crate) const CHECKIN_LOGIN_LABEL: &str = "checkin-login";
pub(crate) const CHECKIN_LOGIN_EVENT: &str = "checkin-login-captured";
pub(crate) static CHECKIN_LOGIN_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(crate) struct CheckinLoginCfg {
    pub(crate) title: &'static str,
    pub(crate) login_url: &'static str,
    pub(crate) cookie_url: &'static str,
    /// cookie 可能按 Path 下发，逐个地址探测（643：天翼根路径落应用广场读不到）
    pub(crate) cookie_urls: &'static [&'static str],
    /// cookie 抓不到时读 localStorage 的键（注入脚本桥接回 acm_ls_capture cookie）
    pub(crate) storage_keys: &'static [&'static str],
    pub(crate) mode_whole: bool,
    pub(crate) cookie_names: &'static [&'static str],
    /// 旧版带前缀的 token cookie 名后缀（如 <前缀>raccoon_token）
    pub(crate) cookie_name_suffixes: &'static [&'static str],
    /// 凭据只在当前页路径命中其一后才抓（防登录页游客 token 抢先关窗）
    pub(crate) success_path_prefixes: &'static [&'static str],
    pub(crate) required_any: &'static [&'static str],
    /// whole 模式必须全部包含才抓（DuMate 半套 cookie 会验证失败）
    pub(crate) required_all: &'static [&'static str],
    pub(crate) allowed_hosts: &'static [&'static str],
}

pub(crate) fn checkin_login_cfg(platform: &str) -> Option<CheckinLoginCfg> {
    Some(match platform {
        "doubao" => CheckinLoginCfg { title: "豆包登录 · AI 魔方", login_url: "https://www.doubao.com/chat/", cookie_url: "https://www.doubao.com/chat/", cookie_urls: &["https://www.doubao.com/", "https://www.doubao.com/chat/", "https://doubao.com/", "https://www.doubao.com/passport/", "https://passport.bytedance.com/", "https://www.bytedance.com/", "https://zijieapi.com/"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["sessionid", "sessionid_ss", "sid_tt", "sid_guard", "uid_tt", "uid_tt_ss"], required_all: &[], allowed_hosts: &["doubao.com", "bytedance.com", "zijieapi.com", "feishu.cn", "larksuite.com", "snssdk.com"] },
        "xiaohuanxiong" => CheckinLoginCfg { title: "商汤小浣熊登录 · AI 魔方", login_url: "https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome", cookie_url: "https://xiaohuanxiong.com/work/home", cookie_urls: &["https://xiaohuanxiong.com/", "https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome", "https://xiaohuanxiong.com/work/home"], storage_keys: &[], mode_whole: false, cookie_names: &["xhx_token", "raccoon_token"], cookie_name_suffixes: &["raccoon_token"], success_path_prefixes: &["/work"], required_any: &[], required_all: &[], allowed_hosts: &["xiaohuanxiong.com", "sensetime.com", "weixin.qq.com", "qq.com"] },
        "teleagent" => CheckinLoginCfg { title: "天翼 AI 登录 · AI 魔方", login_url: "https://agent.teleai.com.cn/meter/teleagent-login/login", cookie_url: "https://agent.teleai.com.cn/teleagent", cookie_urls: &["https://agent.teleai.com.cn/", "https://agent.teleai.com.cn/teleagent", "https://agent.teleai.com.cn/meter/teleagent-login/login"], storage_keys: &["user_token", "sso_token", "console_token"], mode_whole: false, cookie_names: &["operationToken", "operToken", "x-token", "X-Token"], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &[], required_all: &[], allowed_hosts: &["teleai.com.cn", "189.cn", "chinatelecom.com.cn"] },
        "lingxi" => CheckinLoginCfg { title: "WPS 灵犀登录 · AI 魔方", login_url: "https://lingxi.kdocs.cn/", cookie_url: "https://lingxi.kdocs.cn/", cookie_urls: &["https://lingxi.kdocs.cn/", "https://lingxi.wps.cn/", "https://www.wps.cn/", "https://www.kdocs.cn/", "https://account.wps.cn/", "https://kdocs.cn/", "https://wps.cn/", "https://lingxi.kdocs.cn/api/public/v1/tasks"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["wps_sid", "kso_sid"], required_all: &[], allowed_hosts: &["kdocs.cn", "wps.cn", "wps.com", "kingsoft.com"] },
        "dumate" => CheckinLoginCfg { title: "百度 DuMate 登录 · AI 魔方", login_url: "https://console.bce.baidu.com/", cookie_url: "https://console.bce.baidu.com/", cookie_urls: &["https://console.bce.baidu.com/", "https://bce.baidu.com/", "https://console.bce.baidu.com/api/dumate/points/loginBonusInfo", "https://passport.baidu.com/", "https://www.baidu.com/"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["bce-sessionid", "bce-session", "SIGNIN_UC", "bce-login-display-name"], required_all: &["bce-user-info"], allowed_hosts: &["baidu.com"] },
        _ => return None,
    })
}

pub(crate) fn host_allowed(host: &str, allowed: &[&str]) -> bool {
    allowed.iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

pub(crate) fn percent_decode(v: &str) -> String {
    let bytes = v.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&v[i + 1..i + 3], 16) {
                out.push(b); i += 3; continue;
            }
        }
        out.push(bytes[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 692 系统钥匙串密码窗根因：WPS 灵犀登录页会把 WebCrypto 密钥存进
/// IndexedDB，WebKit 用钥匙串里的「<App> WebCrypto Master Key」包裹它。
/// 此前登录窗 incognito 无痕存储，关窗即丢弃 IndexedDB，每次登录页面都
/// 重新生成并存密钥、每次都要读钥匙串主密钥，于是每次弹系统密码窗
/// （App 自身不把密钥存 IndexedDB，设备密钥材料在 localStorage）。
/// 正当解法：macOS 登录/授权窗改用每平台专用的持久 WKWebsiteDataStore
/// （data_store_identifier，macOS 14+），IndexedDB 跨登录保留、页面复用
/// 已存密钥不再反复包裹；开窗先清 cookie 再导航登录页，保住多账号
/// 每次重新登录。非 macOS 无此钥匙串机制，保持 incognito。
pub(crate) fn login_data_store_id(key: &str) -> [u8; 16] {
    match key {
        "lingxi" => *b"acm-login-lingxi",
        "doubao" => *b"acm-login-doubao",
        "dumate" => *b"acm-login-dumate",
        "teleagent" => *b"acm-login-teleag",
        "xiaohuanxiong" => *b"acm-login-xhx\0\0\0",
        "oauth" => *b"acm-oauth-marvis",
        _ => *b"acm-login-other\0",
    }
}

/// 700 多账号隔离：692 每平台一个持久 store 只清 cookie、不清
/// localStorage/IndexedDB，小浣熊页面登录态在 localStorage（697 实证），
/// 第二个账号开登录窗被上个账号 localStorage 自动登录带进去、只能登
/// 一个账号；领取窗同 store 残留旧 token 还会被当新凭据回存串号。
/// 改每账号独立持久 store：标识由平台+账号稳定槽位（账户池账号 id，
/// 新账号登录用前端生成的新槽位、捕获后绑定到账号）确定性哈希，
/// 同账号重启后同一 store、不同账号互不覆盖。持久性不变（IndexedDB
/// 跨登录保留），只是粒度从平台改账号，钥匙串窗不复发；灵犀例外保留
/// 692 平台 store（其 WebCrypto 密钥已在该 store 的 IndexedDB 里，
/// 换新 store 会让页面重新生成密钥、有再弹钥匙串窗的风险），灵犀靠
/// 开窗清 cookie+初始化脚本清 localStorage/sessionStorage 隔离登录态，
/// IndexedDB 不动。macOS<14 无 data_store_identifier API（wry 回落
/// 默认持久 store），等价隔离靠清 cookie+清存储脚本+注入；非 macOS
/// 桌面保持 incognito 每窗隔离。
pub(crate) fn account_data_store_id(platform: &str, slot: &str) -> [u8; 16] {
    // 双路 FNV-1a 64（不同偏移基）拼 16 字节，确定性、无需外部 crate
    let seed = format!("acm-acct:{platform}:{slot}");
    let mut out = [0u8; 16];
    for (half, basis) in [(0usize, 0xcbf29ce484222325u64), (1usize, 0x84222325cbf29ce4u64)] {
        let mut h = basis;
        for b in seed.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        out[half * 8..half * 8 + 8].copy_from_slice(&h.to_be_bytes());
    }
    out
}

/// 登录窗开窗清存储脚本（700）：只清 localStorage/sessionStorage，
/// 不碰 IndexedDB（灵犀 WebCrypto 密钥在里面，清了会再弹钥匙串窗）。
/// 每窗只清一次（sessionStorage 标记），登录流程中途写的状态不被
/// 后续导航的初始化脚本反复清掉。
pub(crate) const LOGIN_CLEAR_STORAGE_SCRIPT: &str = "(function(){try{if(sessionStorage.getItem('acm_login_cleared'))return;try{localStorage.clear();}catch(e){}try{sessionStorage.clear();}catch(e){}sessionStorage.setItem('acm_login_cleared','1');}catch(e){}})();";

/// 清掉登录窗专用存储里的全部 cookie（只清 cookie，IndexedDB 保留），
/// 保证每次打开都是重新登录、多账号互不串号。须在非主线程调用
/// （cookies() 走主线程派发），调用方放在轮询线程开头。
pub(crate) fn clear_login_cookies(win: &tauri::WebviewWindow) {
    if let Ok(cookies) = win.cookies() {
        for cookie in cookies {
            let _ = win.delete_cookie(cookie);
        }
    }
}

#[tauri::command]
pub(crate) fn open_checkin_login(app: tauri::AppHandle, platform: String, account_slot: Option<String>) -> Result<String, String> {
    let cfg = checkin_login_cfg(&platform).ok_or("该平台不支持登录获取")?;
    let gen = CHECKIN_LOGIN_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    // 684：旧登录窗关闭是异步的（或被用户切到后台未关），固定 label 立刻
    // 重建会报 "a webview with label `checkin-login` already exists" 且再也
    // 打不开。关掉所有旧登录窗，新窗用带代次的唯一 label，互不阻塞。
    for (label, w) in app.webview_windows() {
        if label.starts_with(CHECKIN_LOGIN_LABEL) { let _ = w.close(); }
    }
    let win_label = format!("{CHECKIN_LOGIN_LABEL}-{gen}");
    let parsed: tauri::Url = cfg.login_url.parse().map_err(|_| "登录地址不正确".to_string())?;
    let allowed: Vec<String> = cfg.allowed_hosts.iter().map(|s| s.to_string()).collect();
    // 680：DuMate（百度云控制台）登录页是宽版双栏，右侧扫码区在 1080 窗宽
    // 下被裁切看不到；该平台开 1320 宽并设最小尺寸，其余平台保持原尺寸。
    // 全部登录窗居中打开并允许 Cmd/Ctrl +/- 缩放，页面再宽也能缩完整。
    let (win_w, win_h, min_w, min_h) = if platform == "dumate" {
        (1320.0, 840.0, 1180.0, 700.0)
    } else {
        (1080.0, 760.0, 880.0, 600.0)
    };
    // 692：先开空白页，轮询线程清完 cookie 再导航登录页，避免持久存储里
    // 上个账号的会话被页面自动登录带进去。parsed 在线程里由 login_url 重解析。
    let _ = parsed;
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "登录地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &win_label, tauri::WebviewUrl::External(blank))
        .initialization_script(LOGIN_CLEAR_STORAGE_SCRIPT)
        .title(cfg.title)
        .inner_size(win_w, win_h)
        .min_inner_size(min_w, min_h)
        .center()
        .zoom_hotkeys_enabled(true)
            .on_navigation(move |url| {
            url.as_str() == "about:blank"
                || (url.scheme() == "https"
                && url.host_str().map(|h| allowed.iter().any(|d| h == d || h.ends_with(&format!(".{d}")))).unwrap_or(false))
        });
    #[cfg(target_os = "macos")]
    {
        // 700：有账号槽位且非灵犀 → 每账号独立持久 store；灵犀/无槽位
        // 保留 692 每平台 store（理由见 account_data_store_id 注释）
        let slot = account_slot.as_deref().map(str::trim).filter(|v| !v.is_empty());
        builder = builder.data_store_identifier(match slot {
            Some(slot) if platform != "lingxi" => account_data_store_id(&platform, slot),
            _ => login_data_store_id(&platform),
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &account_slot;
        builder = builder.incognito(true);
    }
    let win = builder
        .build()
        .map_err(|e| format!("打开登录窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        let probe_urls: Vec<tauri::Url> = cfg.cookie_urls.iter()
            .filter_map(|u| u.parse::<tauri::Url>().ok()).collect();
        let login_parsed: Option<tauri::Url> = cfg.login_url.parse().ok();
        // 692：清 cookie（保留 IndexedDB）后才进登录页
        if let Some(w) = handle.get_webview_window(&win_label) {
            clear_login_cookies(&w);
            if let Some(u) = login_parsed.clone() {
                let _ = w.navigate(u);
            }
        }
        let mut last_path = String::new();
        let mut seen_names: Vec<String> = Vec::new();
        // 689 游客基线门：DuMate 的 bce-user-info（csrftoken）与灵犀 kso_sid
        // 在未登录时就会下发，旧逻辑一开窗就满足 required、抢先关窗抓到游客
        // cookie，验证必失败。记录开窗基线里 required cookie 的值，捕获必须
        // 等登录后这些值变化（会话轮换）或新出现；基线本就不满足的平台不受影响。
        let mut baseline: Option<Vec<(String, String)>> = None;
        let mut stable_ticks = 0u32;
        let mut navigated = false;
        // 690 关窗恢复：每轮留最后一份整罐快照，用户登录成功后关窗时
        // 无痕存储随窗消失、探不到了，用快照整罐交前端验证裁决，不白扫。
        let mut last_pairs: Vec<(String, String)> = Vec::new();
        let fail_msg = |last_path: &str, seen: &[String]| -> String {
            let where_ = if last_path.is_empty() { "登录页".to_string() } else { format!("停在 {last_path}") };
            let names = if seen.is_empty() { "还没读到任何登录 Cookie".to_string() }
                else { format!("只读到 Cookie：{}", seen.join("、")) };
            format!("未抓到凭据（{where_}，{names}）。请确认已登录成功并进入应用内页后稍等自动抓取，或按使用说明粘贴凭据兜底")
        };
        // 最多等 5 分钟；用户关窗即明示失败原因
        for tick in 0..300u32 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if CHECKIN_LOGIN_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            let Some(w) = handle.get_webview_window(&win_label) else {
                if let Some(main) = handle.get_webview_window("main") {
                    // 690：已登录证据（uid 出现，或整罐相对游客基线新增了
                    // cookie 名）时关窗不算失败——最后快照整罐发出，前端
                    // 调验证接口裁决；没登录就关窗仍明示失败原因。
                    let logged_evidence = cfg.mode_whole && !last_pairs.is_empty() && (
                        last_pairs.iter().any(|(n, _)| n == "uid")
                        || baseline.as_ref().map(|base| last_pairs.iter().any(|(n, _)| {
                            n != "acm_doc_cookie" && n != "acm_ls_capture" && n != "acm_capture_now"
                                && !base.iter().any(|(bn, _)| bn == n)
                        })).unwrap_or(false));
                    if logged_evidence {
                        let cred = last_pairs.iter()
                            .filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                            .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
                        let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                            "platform": platform, "outcome": "captured", "credential": cred,
                        }));
                    } else {
                        let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                            "platform": platform, "outcome": "closed",
                            "message": format!("登录窗口已关闭，{}", fail_msg(&last_path, &seen_names)),
                        }));
                    }
                }
                return;
            };
            // 当前页 + 配置探测地址一起读（cookie 可能按 Path 下发）
            let mut urls = probe_urls.clone();
            let mut cur_path = String::new();
            if let Ok(cur) = w.url() {
                last_path = format!("{}{}", cur.host_str().unwrap_or(""), cur.path());
                cur_path = cur.path().to_string();
                if cur.scheme() == "https" { urls.push(cur); }
            }
            let mut pairs: Vec<(String, String)> = Vec::new();
            // 690 根因：wry macOS cookies_for_url 只精确匹配 host，父域
            // cookie（wps_sid 在 .wps.cn/.kdocs.cn、bce-sessionid 在
            // .baidu.com）永远探不到，document.cookie 又读不到 HttpOnly，
            // 登录成功也抓不到。改先 cookies() 全量读（含 HttpOnly），
            // 按平台白名单域过滤；cookies_for_url 作补充合并。
            if let Ok(all) = w.cookies() {
                // 同名 cookie 可能同时有父域会话版（.kdocs.cn 的 kso_sid）
                // 与子域游客版，按域长升序先父域后子域去重，父域优先。
                let mut jar: Vec<(String, String, String)> = Vec::new();
                for c in all.iter() {
                    let (n, v) = (c.name().to_string(), c.value().to_string());
                    if v.is_empty() { continue; }
                    let dom = c.domain().unwrap_or("").trim_start_matches('.').to_string();
                    if !dom.is_empty() && !host_allowed(&dom, cfg.allowed_hosts) { continue; }
                    jar.push((n, v, dom));
                }
                jar.sort_by_key(|(_, _, dom)| dom.len());
                for (n, v, _) in jar {
                    if !seen_names.contains(&n) && n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now" { seen_names.push(n.clone()); }
                    if !pairs.iter().any(|(pn, _)| *pn == n) { pairs.push((n, v)); }
                }
            }
            for u in &urls {
                if let Ok(cookies) = w.cookies_for_url(u.clone()) {
                    for c in cookies.iter() {
                        let (n, v) = (c.name().to_string(), c.value().to_string());
                        if v.is_empty() { continue; }
                        if !seen_names.contains(&n) && n != "acm_ls_capture" && n != "acm_doc_cookie" { seen_names.push(n.clone()); }
                        if !pairs.iter().any(|(pn, _)| *pn == n) { pairs.push((n, v)); }
                    }
                }
            }
            // document.cookie 桥接：绕 cookies_for_url 域名/Path 过滤（非 HttpOnly 部分）
            if tick % 2 == 1 {
                let _ = w.eval("(function(){try{if(document.cookie)document.cookie='acm_doc_cookie='+encodeURIComponent(document.cookie)+'; path=/';}catch(e){}})()");
            }
            if let Some((_, bridge)) = pairs.iter().find(|(n, _)| n == "acm_doc_cookie").cloned() {
                let decoded = percent_decode(&bridge);
                for part in decoded.split(';') {
                    if let Some((n, v)) = part.trim().split_once('=') {
                        if !v.is_empty() && !pairs.iter().any(|(pn, _)| pn == n) {
                            if !seen_names.contains(&n.to_string()) { seen_names.push(n.to_string()); }
                            pairs.push((n.to_string(), v.to_string()));
                        }
                    }
                }
            }
            if !pairs.is_empty() { last_pairs = pairs.clone(); }
            // 690 窗内恢复按钮：自动抓取没触发时用户点它，整罐立刻交验证，
            // 不用关窗重扫。按钮只写标记 cookie，轮询读到即抓。
            if cfg.mode_whole && tick % 3 == 0 {
                let _ = w.eval("(function(){try{if(document.getElementById('acm-capture-btn'))return;var b=document.createElement('button');b.id='acm-capture-btn';b.textContent='已登录，抓取凭据';b.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 16px;border:0;border-radius:999px;background:#6d28d9;color:#fff;font-size:14px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)';b.onclick=function(){document.cookie='acm_capture_now=1;path=/';b.textContent='抓取中…'};(document.body||document.documentElement).appendChild(b)}catch(e){}})();");
            }
            // localStorage 兜底：注入脚本把 token 写进 acm_ls_capture cookie 桥接回传
            if !cfg.storage_keys.is_empty() && tick % 3 == 2 {
                let keys = cfg.storage_keys.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(",");
                let js = format!(
                    "(function(){{try{{var ks=[{keys}];for(var i=0;i<ks.length;i++){{var v=localStorage.getItem(ks[i]);if(v){{document.cookie='acm_ls_capture='+encodeURIComponent(v)+'; path=/';break;}}}}}}catch(e){{}}}})()"
                );
                let _ = w.eval(&js);
            }
            let credential: Option<String> = if cfg.mode_whole {
                if (cfg.required_any.is_empty() || cfg.required_any.iter().any(|n| pairs.iter().any(|(name, _)| name == n)))
                    && cfg.required_all.iter().all(|n| pairs.iter().any(|(name, _)| name == n)) {
                    Some(pairs.iter().filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie")
                        .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; "))
                } else { None }
            } else {
                cfg.cookie_names.iter().find_map(|n| pairs.iter().find(|(name, _)| name == n).map(|(_, v)| v.clone()))
                    .or_else(|| cfg.cookie_name_suffixes.iter().find_map(|suffix| pairs.iter().find(|(name, _)| name.ends_with(suffix)).map(|(_, v)| v.clone())))
                    .or_else(|| pairs.iter().find(|(name, _)| name == "acm_ls_capture").map(|(_, v)| percent_decode(v)))
            };
            if baseline.is_none() && tick >= 2 {
                baseline = Some(pairs.clone());
            }
            let credential = credential.filter(|_| {
                if !cfg.mode_whole { return true; }
                let Some(base) = &baseline else { return false; };
                let required: Vec<&str> = cfg.required_any.iter().chain(cfg.required_all.iter()).copied().collect();
                if required.is_empty() { return true; }
                // 基线时 required 就已满足 = 游客 cookie 抢先，必须等值变化
                let base_satisfied = (cfg.required_any.is_empty() || cfg.required_any.iter().any(|n| base.iter().any(|(name, _)| name == n)))
                    && cfg.required_all.iter().all(|n| base.iter().any(|(name, _)| name == n));
                if !base_satisfied { return true; }
                let changed = required.iter().any(|n| {
                    let cur = pairs.iter().find(|(name, _)| name == n).map(|(_, v)| v);
                    let old = base.iter().find(|(name, _)| name == n).map(|(_, v)| v);
                    cur.is_some() && cur != old
                });
                if tick >= 90 { return true; } // 兜底：基线抓晚了也不能卡满 5 分钟
                if changed { stable_ticks += 1; } else { stable_ticks = 0; }
                // 值变化后再稳定 2 秒抓，避免登录跳转中途的半套 cookie
                stable_ticks >= 2
            });
            // 682 小浣熊：登录页先有游客 token，只认 cookie 会在微信扫码前抢先
            // 关窗且验证不过；等扫码后跳回 /work 工作台才算抓到。
            let credential = if cfg.success_path_prefixes.is_empty()
                || cfg.success_path_prefixes.iter().any(|prefix| cur_path.starts_with(prefix)) {
                credential
            } else { None };
            // 690：用户点了窗内「已登录，抓取凭据」——整罐立刻发出交前端
            // 验证接口裁决，不再等 required cookie 出现。
            let credential = if cfg.mode_whole && pairs.iter().any(|(n, _)| n == "acm_capture_now") {
                Some(pairs.iter().filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                    .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; "))
            } else { credential };
            if let Some(cred) = credential {
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                        "platform": platform, "outcome": "captured", "credential": cred,
                    }));
                }
                let _ = w.close();
                return;
            }
            // 落错页（如天翼应用广场）久等无凭据：自动导航回登录入口换票一次
            if platform == "teleagent" && !navigated && tick >= 10 {
                if let (Ok(cur), Some(login)) = (w.url(), login_parsed.clone()) {
                    if cur.path() != login.path() && !seen_names.is_empty() {
                        navigated = true;
                        let _ = w.navigate(login);
                    }
                }
            }
        }
        if let Some(w) = handle.get_webview_window(&win_label) { let _ = w.close(); }
        if let Some(main) = handle.get_webview_window("main") {
            // 690：超时同关窗恢复——有已登录证据就整罐交前端验证裁决
            let logged_evidence = cfg.mode_whole && !last_pairs.is_empty() && (
                last_pairs.iter().any(|(n, _)| n == "uid")
                || baseline.as_ref().map(|base| last_pairs.iter().any(|(n, _)| {
                    n != "acm_doc_cookie" && n != "acm_ls_capture" && n != "acm_capture_now"
                        && !base.iter().any(|(bn, _)| bn == n)
                })).unwrap_or(false));
            if logged_evidence {
                let cred = last_pairs.iter()
                    .filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                    .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
                let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                    "platform": platform, "outcome": "captured", "credential": cred,
                }));
            } else {
                let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                    "platform": platform, "outcome": "timeout",
                    "message": format!("登录超时（5 分钟），{}", fail_msg(&last_path, &seen_names)),
                }));
            }
        }
    });
    Ok("opened".into())
}



/// 695 小浣熊一键手动领取窗：每日 300 改手动滑块领取，滑块由用户本人过。
/// 打开该账号已登录的小浣熊工作台：先清 cookie（逐账号隔离、防串号），
/// 再注入池里该账号的登录 cookie（只认 xhx_token / *raccoon_token，
/// 域名写死 xiaohuanxiong.com，前端不能借此开任意站/种任意 cookie），
/// 导航工作台，用户点「领取积分」过滑块。前端轮询状态接口检测到账后
/// 调 close_xhx_manual_claim 关窗；用户自己关窗/10 分钟超时经事件回报，
/// 前端最后一查定性，关窗未领不误报。凭据不写日志。
pub(crate) const XHX_MANUAL_LABEL: &str = "xhx-manual-claim";
pub(crate) const XHX_MANUAL_EVENT: &str = "xhx-manual-claim-closed";
pub(crate) static XHX_MANUAL_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(serde::Deserialize)]
pub(crate) struct XhxManualCookie {
    pub(crate) name: String,
    pub(crate) value: String,
}

#[tauri::command]
pub(crate) fn open_xhx_manual_claim(app: tauri::AppHandle, label: String, cookies: Vec<XhxManualCookie>, account_slot: Option<String>) -> Result<String, String> {
    if cookies.is_empty() || cookies.iter().any(|c| {
        !(c.name == "xhx_token" || c.name.ends_with("raccoon_token"))
            || c.value.is_empty()
            || c.value.chars().any(|ch| ch == ';' || ch.is_whitespace() || ch.is_control())
    }) {
        return Err("小浣熊登录凭据不合法，请在账户池重新登录后再领取".into());
    }
    let gen = XHX_MANUAL_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    for (win_label, w) in app.webview_windows() {
        if win_label.starts_with(XHX_MANUAL_LABEL) { let _ = w.close(); }
    }
    let win_label = format!("{XHX_MANUAL_LABEL}-{gen}");
    let allowed: Vec<String> = ["xiaohuanxiong.com", "sensetime.com", "weixin.qq.com", "qq.com", "aliyun.com", "aliyuncs.com", "alicdn.com"]
        .iter().map(|s| s.to_string()).collect();
    // 697：695 只种 HttpOnly cookie，页面 JS 读不到 token 仍显示未登录
    // 要扫码。初始化脚本在页面 JS 前把 token 写进 localStorage/
    // sessionStorage/document.cookie 常见键名（网页端以 Bearer 调接口），
    // 首次注入先清旧账号存储逐账号隔离；探针 cookie 回报是否仍未登录。
    // 699：领取无直达 URL，开窗自动点「领取积分」直达滑块（滑块本人过），
    // 游客态不点、回报 guest 明示凭据失效。
    let token_json = serde_json::to_string(&cookies[0].value).unwrap_or_else(|_| "\"\"".into());
    let init_script = format!(
        "(function(){{try{{if(!/(^|\\.)xiaohuanxiong\\.com$/.test(location.hostname))return;\
         var t={token_json};var flag='acm_xhx_injected';\
         if(sessionStorage.getItem(flag)!==t){{try{{localStorage.clear();}}catch(e){{}}\
         sessionStorage.setItem(flag,t);}}\
         var ks=['xhx_token','raccoon_token','token','access_token','accessToken','auth_token','Authorization'];\
         for(var i=0;i<ks.length;i++){{try{{localStorage.setItem(ks[i],t);sessionStorage.setItem(ks[i],t);}}catch(e){{}}}}\
         try{{document.cookie='xhx_token='+t+'; Path=/; Secure; SameSite=Lax';}}catch(e){{}}\
         var tries=0;var iv=setInterval(function(){{try{{tries++;\
         var tx=(document.body&&document.body.innerText)||'';\
         var guest=/注册\\/登录/.test(tx)&&!/领取积分|积分余额|退出登录/.test(tx);\
         if(guest){{document.cookie='acm_xhx_probe=guest; Path=/; Secure; SameSite=Lax';clearInterval(iv);return;}}\
         var els=document.querySelectorAll('button,a,[role=button]');\
         for(var j=0;j<els.length;j++){{var et=(els[j].innerText||'').trim();\
         if(et==='领取积分'||et==='立即领取'){{els[j].click();\
         document.cookie='acm_xhx_probe=logged; Path=/; Secure; SameSite=Lax';clearInterval(iv);return;}}}}\
         if(tries>20)clearInterval(iv);}}catch(e){{}}}},1000);\
         }}catch(e){{}}}})();"
    );
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "领取地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &win_label, tauri::WebviewUrl::External(blank))
        .initialization_script(&init_script)
        .title(format!("商汤小浣熊领取 · {label}"))
        .inner_size(1180.0, 820.0)
        .min_inner_size(880.0, 600.0)
        .center()
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |url| {
            url.as_str() == "about:blank"
                || (url.scheme() == "https"
                    && url.host_str().map(|h| allowed.iter().any(|d| h == d || h.ends_with(&format!(".{d}")))).unwrap_or(false))
        });
    #[cfg(target_os = "macos")]
    {
        // 700：领取窗与该账号登录窗同一独立 store，逐账号互不踢；
        // 无槽位（旧前端）回落 692 平台 store
        let slot = account_slot.as_deref().map(str::trim).filter(|v| !v.is_empty());
        builder = builder.data_store_identifier(match slot {
            Some(slot) => account_data_store_id("xiaohuanxiong", slot),
            None => login_data_store_id("xiaohuanxiong"),
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &account_slot;
        builder = builder.incognito(true);
    }
    let win = builder.build().map_err(|e| format!("打开领取窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        // 清旧 cookie 后注入本账号登录 cookie，回读确认生效再进工作台
        // （逐账号隔离；697 cookie 非 HttpOnly，页面 JS 要读 token）
        if let Some(w) = handle.get_webview_window(&win_label) {
            clear_login_cookies(&w);
            for c in &cookies {
                let cookie = tauri::webview::Cookie::build((c.name.clone(), c.value.clone()))
                    .domain("xiaohuanxiong.com")
                    .path("/")
                    .secure(true)
                    .http_only(false)
                    .build();
                let _ = w.set_cookie(cookie);
            }
            // set_cookie 在 WKWebView 异步落盘，导航抢先会以游客态加载
            for _ in 0..30u32 {
                let ok = w.cookies().map(|cs| cs.iter().any(|c| {
                    (c.name() == "xhx_token" || c.name().ends_with("raccoon_token"))
                        && c.value() == cookies[0].value
                })).unwrap_or(false);
                if ok { break; }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            if let Ok(u) = "https://xiaohuanxiong.com/work/home".parse::<tauri::Url>() {
                let _ = w.navigate(u);
            }
        }
        // 最多等 10 分钟；轮询探针/新 token，关窗/超时回报前端定性。
        // 697 兜底：窗内扫码登录后 token 变化，关窗事件带新凭据回存池。
        let injected = cookies[0].value.clone();
        let mut fresh_cred: Option<String> = None;
        let mut guest_sent = false;
        for _ in 0..600u32 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if XHX_MANUAL_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            let Some(w) = handle.get_webview_window(&win_label) else {
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({
                        "outcome": "closed", "credential": fresh_cred,
                    }));
                }
                return;
            };
            if let Ok(cs) = w.cookies() {
                for c in &cs {
                    if c.name() == "acm_xhx_probe" && c.value() == "guest" && !guest_sent {
                        guest_sent = true;
                        if let Some(main) = handle.get_webview_window("main") {
                            let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({ "outcome": "guest" }));
                        }
                    }
                    if (c.name() == "xhx_token" || c.name().ends_with("raccoon_token"))
                        && !c.value().is_empty() && c.value() != injected {
                        fresh_cred = Some(format!("{}={}", c.name(), c.value()));
                    }
                }
            }
        }
        if let Some(w) = handle.get_webview_window(&win_label) { let _ = w.close(); }
        if let Some(main) = handle.get_webview_window("main") {
            let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({
                "outcome": "timeout", "credential": fresh_cred,
            }));
        }
    });
    Ok("opened".into())
}

#[tauri::command]
pub(crate) fn close_xhx_manual_claim(app: tauri::AppHandle) -> Result<String, String> {
    // 不推进代次：轮询线程发现窗没了回报 closed，前端队列靠它继续下一个
    for (win_label, w) in app.webview_windows() {
        if win_label.starts_with(XHX_MANUAL_LABEL) { let _ = w.close(); }
    }
    Ok("closed".into())
}


/// OAuth 回调拦截（v0.1.638 Marvis）：无痕窗口开 QQ/微信授权页，回调跳回
/// Marvis 域名时在导航前拦截并阻止（code 一次性，不能让服务端消费），
/// 把回调 URL 经事件发主窗口换 token。只允许写死的授权域与回调域。
pub(crate) const OAUTH_CAPTURE_LABEL: &str = "oauth-capture";
pub(crate) static OAUTH_CAPTURE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
pub(crate) fn open_oauth_capture(app: tauri::AppHandle, url: String, callback_host: String, callback_path: String, title: String) -> Result<String, String> {
    let parsed: tauri::Url = url.parse().map_err(|_| "授权地址不正确".to_string())?;
    let host = parsed.host_str().unwrap_or("");
    if parsed.scheme() != "https" || !matches!(host, "graph.qq.com" | "open.weixin.qq.com") {
        return Err("只允许 QQ/微信官方授权页".into());
    }
    if callback_host != "yybadaccess.3g.qq.com" || callback_path != "marvis_oauth" {
        return Err("回调地址不在白名单".into());
    }
    let gen = OAUTH_CAPTURE_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    if let Some(w) = app.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
    let nav_app = app.clone();
    let cb_host = callback_host.clone();
    let cb_path = callback_path.clone();
    // 692：与签到登录窗同口径——macOS 专用持久 data store（IndexedDB 跨
    // 授权保留，避免页面反复存 WebCrypto 密钥弹钥匙串窗），先空白页清
    // cookie 再导航授权页；非 macOS 保持 incognito。
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "授权地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, OAUTH_CAPTURE_LABEL, tauri::WebviewUrl::External(blank))
        .title(title)
        .inner_size(900.0, 720.0)
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Marvis/1.60.3300.408 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36")
        .on_navigation(move |url| {
            if url.as_str() == "about:blank" { return true; }
            if url.scheme() != "https" { return false; }
            let h = url.host_str().unwrap_or("");
            if h == cb_host && url.path().contains(&cb_path) {
                if let Some(main) = nav_app.get_webview_window("main") {
                    let _ = main.emit("oauth-callback-captured", serde_json::json!({
                        "outcome": "ok", "url": url.to_string(),
                    }));
                }
                let close_app = nav_app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    if let Some(w) = close_app.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
                });
                return false;
            }
            matches!(h, "graph.qq.com" | "open.weixin.qq.com")
                || h.ends_with(".qq.com") || h.ends_with(".weixin.qq.com")
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.data_store_identifier(login_data_store_id("oauth"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.incognito(true);
    }
    let win = builder
        .build()
        .map_err(|e| format!("打开授权窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        // 692：清 cookie（保留 IndexedDB）后才进授权页
        if let Some(w) = handle.get_webview_window(OAUTH_CAPTURE_LABEL) {
            clear_login_cookies(&w);
            let _ = w.navigate(parsed);
        }
        for _ in 0..300 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if OAUTH_CAPTURE_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            if handle.get_webview_window(OAUTH_CAPTURE_LABEL).is_none() {
                // 正常拦截后也会关窗；前端已 resolve 时重复事件会被忽略（监听已解除）
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit("oauth-callback-captured", serde_json::json!({
                        "outcome": "closed", "error": "授权窗口已关闭，可重试",
                    }));
                }
                return;
            }
        }
        if let Some(w) = handle.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
    });
    Ok("opened".into())
}

/// 图标显示模式：both（Dock+菜单栏）/ dock（仅 Dock，关主窗即退出）/ menubar（仅菜单栏）
pub(crate) static ICON_MODE: OnceLock<std::sync::Mutex<String>> = OnceLock::new();

pub(crate) fn icon_mode() -> String {
    ICON_MODE
        .get_or_init(|| std::sync::Mutex::new("both".to_string()))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "both".to_string())
}

pub(crate) fn set_icon_mode(mode: &str) {
    if let Ok(mut g) = ICON_MODE.get_or_init(|| std::sync::Mutex::new("both".to_string())).lock() {
        *g = mode.to_string();
    }
}

/// 迷你窗闲置自动关闭：代次（每次显示 +1，旧计时作废）/ 鼠标悬停中 / 已有交互
pub(crate) static MINI_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub(crate) static MINI_HOVER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(crate) static MINI_INTERACTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 迷你窗显示后启动闲置计时：无任何交互、且鼠标不在窗口上时，约 5 秒后自动隐藏。
/// 鼠标悬停会清零计时；一旦有交互（前端上报）本次显示不再自动关闭。
pub(crate) fn arm_mini_autohide(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let gen = MINI_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    MINI_INTERACTED.store(false, Ordering::SeqCst);
    MINI_HOVER.store(false, Ordering::SeqCst);
    std::thread::spawn(move || {
        let mut idle_ms: u64 = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if MINI_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            if MINI_INTERACTED.load(Ordering::SeqCst) {
                return;
            }
            let Some(w) = app.get_webview_window(MINI_LABEL) else { return };
            if !w.is_visible().unwrap_or(false) {
                return;
            }
            if MINI_HOVER.load(Ordering::SeqCst) {
                idle_ms = 0;
                continue;
            }
            idle_ms += 250;
            if idle_ms >= 5000 {
                let _ = w.hide();
                return;
            }
        }
    });
}

/// 前端上报：鼠标是否悬停在迷你窗上
#[tauri::command]
pub(crate) fn mini_hover(inside: bool) {
    MINI_HOVER.store(inside, std::sync::atomic::Ordering::SeqCst);
}

/// 前端上报：用户在迷你窗内有操作（点击/按键），本次显示取消自动关闭
#[tauri::command]
pub(crate) fn mini_interacted() {
    MINI_INTERACTED.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 前端下发图标显示模式：both / dock / menubar
#[tauri::command]
pub(crate) fn icon_display_apply(app: tauri::AppHandle, mode: String) {
    set_icon_mode(&mode);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(mode != "dock");
    }
    #[cfg(target_os = "macos")]
    {
        let policy = if mode == "menubar" {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        };
        let _ = app.set_activation_policy(policy);
    }
}

/// 最近一次托盘图标的物理矩形（x, y, w, h）：迷你窗据此定位到图标正下方弹出
pub(crate) static TRAY_RECT: OnceLock<std::sync::Mutex<Option<(i32, i32, i32, i32)>>> = OnceLock::new();

pub(crate) fn tray_rect_store() -> &'static std::sync::Mutex<Option<(i32, i32, i32, i32)>> {
    TRAY_RECT.get_or_init(|| std::sync::Mutex::new(None))
}

pub(crate) fn show_main_window(app: &tauri::AppHandle, section: Option<&str>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        if let Some(s) = section {
            let _ = w.emit("acm-navigate", s);
        }
    }
}

pub(crate) fn toggle_mini_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window(MINI_LABEL) {
        if w.is_visible().unwrap_or(false) {
            MINI_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = w.hide();
        } else {
            // 定位：优先贴托盘图标正下方弹出（与图标水平居中对齐）；从未点过托盘
            // （快捷键呼出）时退回主显示器右上角。全部用物理像素计算——逻辑宽度
            // 直接相减会在 Retina 屏上让窗口溢出屏幕右缘、右侧数据被切掉。
            if let Ok(Some(monitor)) = w.primary_monitor() {
                let scale = monitor.scale_factor();
                let mon_w = monitor.size().width as i32;
                let mon_h = monitor.size().height as i32;
                let win_w = w.outer_size().map(|s| s.width as i32).unwrap_or((348.0 * scale) as i32);
                let win_h = w.outer_size().map(|s| s.height as i32).unwrap_or((470.0 * scale) as i32);
                let edge = (8.0 * scale) as i32;
                let gap = (4.0 * scale) as i32;
                let anchored = tray_rect_store().lock().ok().and_then(|g| *g);
                let (x, y) = match anchored {
                    Some((rx, ry, rw, rh)) => {
                        let cx = rx + rw / 2;
                        let x = (cx - win_w / 2).clamp(edge, (mon_w - win_w - edge).max(edge));
                        // 图标在屏幕上半部（macOS 菜单栏）→ 窗口在其下方；下半部（Windows 任务栏）→ 窗口在其上方
                        let y = if ry + rh / 2 <= mon_h / 2 { ry + rh + gap } else { (ry - win_h - gap).max(edge) };
                        (x, y)
                    }
                    None => ((mon_w - win_w - (12.0 * scale) as i32).max(0), (32.0 * scale) as i32),
                };
                let _ = w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
            }
            let _ = w.show();
            let _ = w.set_focus();
            arm_mini_autohide(app.clone());
        }
    }
}

/// 前端下发快捷键设置：先注销壳自己之前注册的那批，再按开关与自定义组合重新注册（设置页动态生效）
#[tauri::command]
pub(crate) fn shortcuts_apply(app: tauri::AppHandle, enabled: bool, ai: Option<String>, mini: Option<String>) -> Result<(), String> {
    let gs = app.global_shortcut();
    if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
        for sc in store.drain(..) {
            let _ = gs.unregister(sc);
        }
    }
    if !enabled {
        return Ok(());
    }
    let parse = |s: Option<String>| -> Result<Option<Shortcut>, String> {
        match s {
            None => Ok(None),
            // 不拼上游解析原文（muda 的英文报错含仓库链接，不给用户看）
            Some(v) => v
                .parse::<Shortcut>()
                .map(Some)
                .map_err(|_| format!("「{v}」不是有效的快捷键组合，请重新录入")),
        }
    };
    if let Some(sc) = parse(ai)? {
        let h = app.clone();
        gs.on_shortcut(sc, move |_app, _s, event| {
            if event.state == ShortcutState::Pressed {
                show_main_window(&h, Some("ai"));
            }
        })
        .map_err(|_| "注册 AI 助手快捷键失败（可能被其他应用占用）".to_string())?;
        if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
            store.push(sc);
        }
    }
    if let Some(sc) = parse(mini)? {
        let h = app.clone();
        gs.on_shortcut(sc, move |_app, _s, event| {
            if event.state == ShortcutState::Pressed {
                toggle_mini_window(&h);
            }
        })
        .map_err(|_| "注册迷你窗快捷键失败（可能被其他应用占用）".to_string())?;
        if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
            store.push(sc);
        }
    }
    Ok(())
}

/// 显示主窗口并（可选）跳转到指定页签（迷你窗/托盘/快捷键共用）
#[tauri::command]
pub(crate) fn show_main(app: tauri::AppHandle, section: Option<String>) {
    show_main_window(&app, section.as_deref());
}

/// 迷你窗「刷新余额」（v0.1.587）：只给主窗口发事件请其代刷，不显示主窗口；
/// 保险箱会话只在主窗口，结果由主窗口写回本机键供迷你窗读。
#[tauri::command]
pub(crate) fn mini_refresh_balances(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.emit("acm-refresh-balances", ());
    }
}

#[tauri::command]
pub(crate) fn mini_hide(app: tauri::AppHandle) {
    MINI_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(MINI_LABEL) {
        let _ = w.hide();
    }
}

#[tauri::command]
pub(crate) fn quit_app(app: tauri::AppHandle) {
    if update_close_gate(&app, "exit") {
        return;
    }
    app.exit(0);
}

/// Mac 系统毛玻璃增强（v0.1.294）：液态玻璃风格开启时给主窗口挂系统
/// NSVisualEffectView（Sidebar 材质）作底材，前端再把壳/侧边栏底色调透让它透上来；
/// 关闭即撤除。窗口透明由 tauri.macos.conf.json 的 transparent + macOSPrivateApi 保证。
/// 非 macOS 平台为空操作（CSS 液态玻璃在所有平台都有效，系统底材只是 Mac 的增强）。
#[tauri::command]
pub(crate) fn set_window_glass(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        if let Some(w) = app.get_webview_window("main") {
            if enabled {
                let effects = EffectsBuilder::new()
                    .effect(Effect::Sidebar)
                    .state(EffectState::Active)
                    .build();
                let _ = w.set_effects(Some(effects));
            } else {
                let _ = w.set_effects(None);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, enabled);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn autostart_is_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn autostart_set(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let m = app.autolaunch();
    if enabled { m.enable() } else { m.disable() }.map_err(|e| e.to_string())
}

/// 静默启动标记文件（app 数据目录）：存在=开启。Rust 在 webview 加载前就要
/// 做显隐决定，读不了前端 localStorage，故用标记文件存这个设备级偏好。
pub(crate) fn silent_start_flag_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("silent_start.flag"))
}

pub(crate) fn silent_start_enabled(app: &tauri::AppHandle) -> bool {
    silent_start_flag_path(app).map(|p| p.exists()).unwrap_or(false)
}

#[tauri::command]
pub(crate) fn silent_start_get(app: tauri::AppHandle) -> bool {
    silent_start_enabled(&app)
}

#[tauri::command]
pub(crate) fn silent_start_set(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let path = silent_start_flag_path(&app).ok_or("无法定位应用数据目录")?;
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, b"1").map_err(|e| e.to_string())?;
        // 自启项若是旧版本注册的（不带 --autostart 参数），重写一次让参数生效
        let m = app.autolaunch();
        if m.is_enabled().unwrap_or(false) {
            let _ = m.disable();
            let _ = m.enable();
        }
    } else if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 本次进程是否由开机自启拉起（自启注册时带 --autostart 参数，手动打开没有）
pub(crate) fn launched_from_autostart() -> bool {
    std::env::args().any(|a| a == "--autostart")
}

pub(crate) fn setup_desktop_shell(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();

    // 上一进程若为装更新而退出（退出前落了待确认标记且布防了重启脚本），
    // 本进程即是被拉起的新版：据标记在 diag 里补 install-done 并清标记，
    // 让「装完没回来」这类问题在日志里闭环可查（v0.1.500）。
    confirm_pending_install(&app.package_info().version.to_string());

    // 主窗口默认隐藏创建（tauri.conf visible:false）：普通启动立刻显示；
    // 开机自启 + 静默启动开启时不显示，只常驻托盘/菜单栏（v0.1.298）
    if let Some(main) = app.get_webview_window("main") {
        if !(launched_from_autostart() && silent_start_enabled(&handle)) {
            let _ = main.show();
        }
    }

    // 主窗口关闭行为随图标模式：菜单栏常驻（both/menubar）时隐藏到托盘；仅 Dock 时关窗即退出
    if let Some(main) = app.get_webview_window("main") {
        let main_for_event = main.clone();
        let handle_for_event = handle.clone();
        main.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 待安装更新已布防（v0.1.474）：先拦下交给前端（等任务结束装更新），
                // 前端放行或装完重启前窗口保持原样
                let action = if icon_mode() == "dock" { "exit" } else { "hide" };
                if update_close_gate(&handle_for_event, action) {
                    api.prevent_close();
                    return;
                }
                if icon_mode() == "dock" {
                    handle_for_event.exit(0);
                } else {
                    api.prevent_close();
                    let _ = main_for_event.hide();
                }
            }
        });
    }

    // 迷你窗：隐藏创建，点托盘图标或快捷键时在右上角切换显隐
    let mini = tauri::WebviewWindowBuilder::new(app.handle(), MINI_LABEL, tauri::WebviewUrl::App("index.html#/mini".into()))
        .title("AI 魔方 · 速览")
        .inner_size(348.0, 470.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
    let mini_for_event = mini.clone();
    let handle_for_mini = handle.clone();
    mini.on_window_event(move |event| {
        match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = mini_for_event.hide();
            }
            // 点击窗口之外（桌面 / 其他应用 / 主窗口）→ 收起，原生弹出层行为。
            // 延迟 200ms 并校验代次：点托盘图标切换时由切换逻辑先处理，避免刚关又开。
            tauri::WindowEvent::Focused(false) => {
                let gen = MINI_GEN.load(std::sync::atomic::Ordering::SeqCst);
                let app = handle_for_mini.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    if MINI_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
                        return;
                    }
                    if let Some(w) = app.get_webview_window(MINI_LABEL) {
                        if w.is_visible().unwrap_or(false) && !w.is_focused().unwrap_or(false) {
                            let _ = w.hide();
                        }
                    }
                });
            }
            _ => {}
        }
    });

    // 托盘菜单（右键）：打开主窗口 / AI 助手 / 今日签到 / 退出
    let menu = MenuBuilder::new(app.handle())
        .item(&MenuItem::with_id(app.handle(), "open-main", "打开主窗口", true, None::<&str>)?)
        .item(&MenuItem::with_id(app.handle(), "open-ai", "AI 助手", true, None::<&str>)?)
        .item(&MenuItem::with_id(app.handle(), "open-checkin", "今日签到", true, None::<&str>)?)
        .separator()
        .item(&MenuItem::with_id(app.handle(), "quit", "退出 AI 魔方", true, None::<&str>)?)
        .build()?;

    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("AI 魔方")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-main" => show_main_window(app, None),
            "open-ai" => show_main_window(app, Some("ai")),
            "open-checkin" => show_main_window(app, Some("checkin")),
            "quit" => {
                if !update_close_gate(app, "exit") {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                // 记住托盘图标位置，迷你窗据此定位到图标正下方
                let app = tray.app_handle();
                let scale = app
                    .get_webview_window(MINI_LABEL)
                    .and_then(|w| w.primary_monitor().ok().flatten())
                    .map(|m| m.scale_factor())
                    .unwrap_or(2.0);
                let p: tauri::PhysicalPosition<i32> = rect.position.to_physical(scale);
                let s: tauri::PhysicalSize<u32> = rect.size.to_physical(scale);
                if let Ok(mut g) = tray_rect_store().lock() {
                    *g = Some((p.x, p.y, s.width as i32, s.height as i32));
                }
                toggle_mini_window(app);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    // 全局快捷键：Cmd/Ctrl+Shift+A 呼出 AI 助手；Cmd/Ctrl+Shift+M 切换迷你窗
    #[cfg(target_os = "macos")]
    let mods = Modifiers::SUPER | Modifiers::SHIFT;
    #[cfg(not(target_os = "macos"))]
    let mods = Modifiers::CONTROL | Modifiers::SHIFT;
    let h1 = handle.clone();
    app.global_shortcut().on_shortcut(Shortcut::new(Some(mods), Code::KeyA), move |_app, _sc, event| {
        if event.state == ShortcutState::Pressed {
            show_main_window(&h1, Some("ai"));
        }
    })?;
    let h2 = handle;
    app.global_shortcut().on_shortcut(Shortcut::new(Some(mods), Code::KeyM), move |_app, _sc, event| {
        if event.state == ShortcutState::Pressed {
            toggle_mini_window(&h2);
        }
    })?;
    // 记录壳的默认快捷键，shortcuts_apply 重注册时只注销这一批
    if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
        store.push(Shortcut::new(Some(mods), Code::KeyA));
        store.push(Shortcut::new(Some(mods), Code::KeyM));
    }
    Ok(())
}


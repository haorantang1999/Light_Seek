mod keyring_store;
mod quick_ask;
mod url_fetch;

/// 把 Windows 系统代理设置写入环境变量，让 Rust 侧的 reqwest 走与浏览器相同的代理。
///
/// 浏览器（WebView2）默认遵循系统代理，改为 Rust 侧发请求后若不继承，
/// 在开启 fake-ip 的代理环境下国内接口（如 api.minimax.cn）会解析到保留地址段而连不上。
/// 必须在 tauri_plugin_http 初始化之前调用，reqwest 会在建 client 时读取这些变量。
#[cfg(target_os = "windows")]
fn apply_system_proxy() {
  use winreg::enums::HKEY_CURRENT_USER;
  use winreg::RegKey;

  // 已显式配置过环境变量时不覆盖
  if std::env::var_os("HTTPS_PROXY").is_some() || std::env::var_os("ALL_PROXY").is_some() {
    return;
  }
  let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
    .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
  else {
    return;
  };
  let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
  let server: String = key.get_value("ProxyServer").unwrap_or_default();
  if enabled == 0 || server.trim().is_empty() {
    return;
  }
  // ProxyServer 可能是 "host:port"，也可能是 "http=host:port;https=host:port" 的分协议写法
  let target = if server.contains('=') {
    server
      .split(';')
      .find_map(|part| part.trim().strip_prefix("https="))
      .or_else(|| {
        server
          .split(';')
          .find_map(|part| part.trim().strip_prefix("http="))
      })
      .unwrap_or(&server)
      .to_string()
  } else {
    server.trim().to_string()
  };
  if target.is_empty() {
    return;
  }
  let url = if target.starts_with("http://") || target.starts_with("https://") || target.starts_with("socks") {
    target
  } else {
    format!("http://{target}")
  };
  // SAFETY: 进程启动阶段单线程执行，此时尚未创建其他线程，不会与并发读写环境变量冲突
  unsafe {
    std::env::set_var("HTTPS_PROXY", &url);
    std::env::set_var("HTTP_PROXY", &url);
  }
  // ProxyOverride 是分号分隔，reqwest 的 NO_PROXY 用逗号分隔且不认 <local>
  let bypass: String = key.get_value("ProxyOverride").unwrap_or_default();
  let no_proxy = bypass
    .split(';')
    .map(str::trim)
    .filter(|item| !item.is_empty() && *item != "<local>")
    .collect::<Vec<_>>()
    .join(",");
  if !no_proxy.is_empty() {
    // SAFETY: 同上
    unsafe {
      std::env::set_var("NO_PROXY", &no_proxy);
    }
  }
}

#[cfg(not(target_os = "windows"))]
fn apply_system_proxy() {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  apply_system_proxy();
  tauri::Builder::default()
    .manage(keyring_store::KeyringState::default())
    .manage(quick_ask::QuickAskState::default())
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .invoke_handler(tauri::generate_handler![
      keyring_store::set_provider_key,
      keyring_store::delete_provider_key,
      keyring_store::get_provider_key,
      keyring_store::get_provider_key_statuses,
      url_fetch::fetch_public_url,
      quick_ask::set_quick_ask_shortcut,
      quick_ask::get_quick_ask_shortcut,
      quick_ask::toggle_quick_ask_window,
      quick_ask::hide_quick_ask_window,
      quick_ask::resize_quick_ask_window,
      quick_ask::handoff_quick_ask,
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      // 预创建隐藏悬浮快问窗并注册默认全局热键（若被占用不阻断主窗口启动）
      if let Err(err) = quick_ask::ensure_quick_ask_window(app.handle()) {
        log::warn!("{err}");
      }
      if let Err(err) =
        quick_ask::register_shortcut(app.handle(), quick_ask::DEFAULT_QUICK_ASK_SHORTCUT)
      {
        log::warn!("default quick-ask shortcut registration skipped: {err}");
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

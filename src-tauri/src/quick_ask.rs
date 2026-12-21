use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const QUICK_ASK_LABEL: &str = "quick-ask";
pub const DEFAULT_QUICK_ASK_SHORTCUT: &str = "Alt+Space";

#[derive(Default)]
pub struct QuickAskState {
  current_shortcut: Mutex<Option<String>>,
}

/// 预创建隐藏的悬浮快问辅助窗口（680×140、无原生标题栏、置顶、隐藏任务栏图标）
pub fn ensure_quick_ask_window(app: &AppHandle) -> Result<(), String> {
  if app.get_webview_window(QUICK_ASK_LABEL).is_some() {
    return Ok(());
  }
  WebviewWindowBuilder::new(
    app,
    QUICK_ASK_LABEL,
    WebviewUrl::App("index.html?mode=quick-ask".into()),
  )
  .title("Light_Seek Quick-Ask")
  .inner_size(680.0, 140.0)
  .min_inner_size(520.0, 120.0)
  .max_inner_size(840.0, 560.0)
  .decorations(false)
  .always_on_top(true)
  .skip_taskbar(true)
  .resizable(true)
  .visible(false)
  .center()
  .build()
  .map_err(|err| format!("failed to build quick-ask window: {err}"))?;
  Ok(())
}

pub fn toggle_window(app: &AppHandle) -> Result<bool, String> {
  ensure_quick_ask_window(app)?;
  let Some(win) = app.get_webview_window(QUICK_ASK_LABEL) else {
    return Err("quick-ask window missing".to_string());
  };
  let visible = win.is_visible().unwrap_or(false);
  if visible {
    let _ = win.hide();
    Ok(false)
  } else {
    let _ = win.center();
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit_to(QUICK_ASK_LABEL, "quick-ask:opened", ());
    Ok(true)
  }
}

pub fn register_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<String, String> {
  let trimmed = shortcut_str.trim();
  if trimmed.is_empty() {
    return Err("shortcut cannot be empty".to_string());
  }
  let parsed: Shortcut = trimmed
    .parse()
    .map_err(|err| format!("invalid shortcut syntax ({trimmed}): {err}"))?;

  let state = app.state::<QuickAskState>();
  let previous = state
    .current_shortcut
    .lock()
    .ok()
    .and_then(|guard| guard.clone());

  // 先尝试注销旧热键（如果相同先跳过注销再重注，失败则回滚）
  if let Some(ref prev) = previous
    && let Ok(prev_sc) = prev.parse::<Shortcut>()
  {
    let _ = app.global_shortcut().unregister(prev_sc);
  }

  let register_res = app
    .global_shortcut()
    .on_shortcut(parsed, |app_handle, _shortcut, event| {
      if event.state() == ShortcutState::Pressed {
        let _ = toggle_window(app_handle);
      }
    });

  if let Err(err) = register_res {
    // 注册失败时尽量恢复原有热键
    if let Some(prev) = previous
      && let Ok(prev_sc) = prev.parse::<Shortcut>()
    {
      let _ = app
        .global_shortcut()
        .on_shortcut(prev_sc, |app_handle, _shortcut, event| {
          if event.state() == ShortcutState::Pressed {
            let _ = toggle_window(app_handle);
          }
        });
    }
    return Err(format!("shortcut conflict or registration error: {err}"));
  }

  if let Ok(mut guard) = state.current_shortcut.lock() {
    *guard = Some(trimmed.to_string());
  }
  Ok(trimmed.to_string())
}

#[tauri::command]
pub fn set_quick_ask_shortcut(app: AppHandle, shortcut: String) -> Result<String, String> {
  register_shortcut(&app, &shortcut)
}

#[tauri::command]
pub fn get_quick_ask_shortcut(app: AppHandle) -> String {
  app
    .state::<QuickAskState>()
    .current_shortcut
    .lock()
    .ok()
    .and_then(|guard| guard.clone())
    .unwrap_or_else(|| DEFAULT_QUICK_ASK_SHORTCUT.to_string())
}

#[tauri::command]
pub fn toggle_quick_ask_window(app: AppHandle) -> Result<bool, String> {
  toggle_window(&app)
}

#[tauri::command]
pub fn hide_quick_ask_window(app: AppHandle) -> Result<(), String> {
  if let Some(win) = app.get_webview_window(QUICK_ASK_LABEL) {
    win.hide().map_err(|err| err.to_string())?;
  }
  Ok(())
}

#[tauri::command]
pub fn resize_quick_ask_window(app: AppHandle, height: f64) -> Result<(), String> {
  if let Some(win) = app.get_webview_window(QUICK_ASK_LABEL) {
    let clamped = height.clamp(140.0, 520.0);
    win
      .set_size(tauri::LogicalSize::new(680.0, clamped))
      .map_err(|err| err.to_string())?;
  }
  Ok(())
}

#[tauri::command]
pub fn handoff_quick_ask(app: AppHandle, payload: serde_json::Value) -> Result<(), String> {
  if let Some(quick) = app.get_webview_window(QUICK_ASK_LABEL) {
    let _ = quick.hide();
  }
  if let Some(main) = app.get_webview_window("main") {
    let _ = main.unminimize();
    let _ = main.show();
    let _ = main.set_focus();
  }
  app
    .emit_to("main", "quick-ask:handoff", payload)
    .map_err(|err| format!("failed to emit handoff event: {err}"))?;
  Ok(())
}

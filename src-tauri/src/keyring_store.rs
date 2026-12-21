use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE_NAME: &str = "com.lightseek.desktop";

/// 进程内会话级凭据缓存，减少对 Windows Credential Manager 的频繁系统调用。
#[derive(Default)]
pub struct KeyringState {
  cache: Mutex<HashMap<String, Option<String>>>,
}

fn validate_provider_id(provider_id: &str) -> Result<String, String> {
  let trimmed = provider_id.trim();
  if trimmed.is_empty()
    || trimmed.len() > 64
    || !trimmed
      .chars()
      .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
  {
    return Err("invalid provider_id".to_string());
  }
  Ok(trimmed.to_string())
}

fn account_name(provider_id: &str) -> String {
  format!("api_key:{provider_id}")
}

#[cfg(target_os = "windows")]
fn os_set_secret(provider_id: &str, key: &str) -> Result<(), String> {
  let entry = keyring::Entry::new(SERVICE_NAME, &account_name(provider_id))
    .map_err(|err| format!("keyring init failed: {err}"))?;
  entry
    .set_password(key)
    .map_err(|err| format!("keyring write failed: {err}"))?;
  // 写入后立刻回读校验，确保 Windows 凭据管理器落盘成功，防止迁移误删旧配置
  let verified = entry
    .get_password()
    .map_err(|err| format!("keyring verify failed: {err}"))?;
  if verified != key {
    return Err("keyring verification mismatch".to_string());
  }
  Ok(())
}

#[cfg(not(target_os = "windows"))]
fn os_set_secret(_provider_id: &str, _key: &str) -> Result<(), String> {
  Ok(())
}

#[cfg(target_os = "windows")]
fn os_get_secret(provider_id: &str) -> Result<Option<String>, String> {
  let entry = keyring::Entry::new(SERVICE_NAME, &account_name(provider_id))
    .map_err(|err| format!("keyring init failed: {err}"))?;
  match entry.get_password() {
    Ok(secret) if !secret.is_empty() => Ok(Some(secret)),
    Ok(_) => Ok(None),
    Err(keyring::Error::NoEntry) => Ok(None),
    Err(err) => Err(format!("keyring read failed: {err}")),
  }
}

#[cfg(not(target_os = "windows"))]
fn os_get_secret(_provider_id: &str) -> Result<Option<String>, String> {
  Ok(None)
}

#[cfg(target_os = "windows")]
fn os_delete_secret(provider_id: &str) -> Result<(), String> {
  let entry = keyring::Entry::new(SERVICE_NAME, &account_name(provider_id))
    .map_err(|err| format!("keyring init failed: {err}"))?;
  match entry.delete_credential() {
    Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
    Err(err) => Err(format!("keyring delete failed: {err}")),
  }
}

#[cfg(not(target_os = "windows"))]
fn os_delete_secret(_provider_id: &str) -> Result<(), String> {
  Ok(())
}

#[tauri::command]
pub fn set_provider_key(
  state: tauri::State<'_, KeyringState>,
  provider_id: String,
  key: String,
) -> Result<(), String> {
  let pid = validate_provider_id(&provider_id)?;
  let secret = key.trim().to_string();
  if secret.is_empty() {
    return delete_provider_key(state, pid);
  }
  os_set_secret(&pid, &secret)?;
  if let Ok(mut guard) = state.cache.lock() {
    guard.insert(pid, Some(secret));
  }
  Ok(())
}

#[tauri::command]
pub fn delete_provider_key(
  state: tauri::State<'_, KeyringState>,
  provider_id: String,
) -> Result<(), String> {
  let pid = validate_provider_id(&provider_id)?;
  os_delete_secret(&pid)?;
  if let Ok(mut guard) = state.cache.lock() {
    guard.insert(pid, None);
  }
  Ok(())
}

#[tauri::command]
pub fn get_provider_key(
  state: tauri::State<'_, KeyringState>,
  provider_id: String,
) -> Result<Option<String>, String> {
  let pid = validate_provider_id(&provider_id)?;
  if let Ok(guard) = state.cache.lock()
    && let Some(cached) = guard.get(&pid)
  {
    return Ok(cached.clone());
  }
  let secret = os_get_secret(&pid)?;
  if let Ok(mut guard) = state.cache.lock() {
    guard.insert(pid, secret.clone());
  }
  Ok(secret)
}

#[tauri::command]
pub fn get_provider_key_statuses(
  state: tauri::State<'_, KeyringState>,
  provider_ids: Vec<String>,
) -> Result<HashMap<String, bool>, String> {
  let mut result = HashMap::new();
  for raw in provider_ids {
    let pid = validate_provider_id(&raw)?;
    let configured = get_provider_key(state.clone(), pid.clone())?.is_some();
    result.insert(pid, configured);
  }
  Ok(result)
}

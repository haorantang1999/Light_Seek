use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use serde::Serialize;
use tokio::net::lookup_host;
use url::Url;

const MAX_RAW_BYTES: usize = 512 * 1024;
const FETCH_TIMEOUT_SECS: u64 = 8;
const MAX_REDIRECTS: usize = 5;

#[derive(Serialize)]
pub struct PublicFetchResponse {
  pub ok: bool,
  pub status: u16,
  pub content_type: String,
  pub text: String,
}

fn is_blocked_ipv4(ip: Ipv4Addr, allow_benchmark_proxy_ip: bool) -> bool {
  let [a, b, _, _] = ip.octets();
  a == 0
    || a == 10
    || a == 127
    || (a == 100 && (64..=127).contains(&b))
    || (a == 169 && b == 254)
    || (a == 172 && (16..=31).contains(&b))
    || (a == 192 && b == 168)
    || (a == 192 && b == 0)
    || (!allow_benchmark_proxy_ip && a == 198 && (b == 18 || b == 19))
    || a >= 224
}

fn is_blocked_ipv6(ip: Ipv6Addr, allow_benchmark_proxy_ip: bool) -> bool {
  if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
    return true;
  }
  if let Some(mapped) = ip.to_ipv4_mapped() {
    return is_blocked_ipv4(mapped, allow_benchmark_proxy_ip);
  }
  let seg0 = ip.segments()[0];
  // 唯一本地 fc00::/7、链路本地 fe80::/10、站点本地 fec0::/10
  (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 || (seg0 & 0xffc0) == 0xfec0
}

pub fn is_public_ip(ip: IpAddr, allow_benchmark_proxy_ip: bool) -> bool {
  match ip {
    IpAddr::V4(v4) => !is_blocked_ipv4(v4, allow_benchmark_proxy_ip),
    IpAddr::V6(v6) => !is_blocked_ipv6(v6, allow_benchmark_proxy_ip),
  }
}

/// 静态 URL SSRF 校验：仅放行公网 HTTP(S)，拦截凭证、localhost/.local、内网与保留 IP。
pub fn validate_public_url(raw: &str) -> Result<Url, String> {
  let parsed = Url::parse(raw).map_err(|_| "invalid url".to_string())?;
  let scheme = parsed.scheme();
  if scheme != "http" && scheme != "https" {
    return Err("unsupported scheme".to_string());
  }
  if !parsed.username().is_empty() || parsed.password().is_some() {
    return Err("url credentials are blocked".to_string());
  }
  let host_str = parsed
    .host_str()
    .ok_or_else(|| "missing host".to_string())?
    .trim_matches(|ch| ch == '[' || ch == ']')
    .trim_end_matches('.')
    .to_ascii_lowercase();
  if host_str.is_empty()
    || host_str == "localhost"
    || host_str.ends_with(".localhost")
    || host_str.ends_with(".local")
  {
    return Err("local host is blocked".to_string());
  }
  if let Ok(ip) = host_str.parse::<IpAddr>() {
    if !is_public_ip(ip, false) {
      return Err("private or reserved IP is blocked".to_string());
    }
    return Ok(parsed);
  }
  if host_str.chars().all(|ch| ch.is_ascii_digit() || ch == '.') {
    return Err("numeric host is blocked".to_string());
  }
  Ok(parsed)
}

fn has_system_proxy() -> bool {
  std::env::var_os("HTTPS_PROXY").is_some()
    || std::env::var_os("HTTP_PROXY").is_some()
    || std::env::var_os("ALL_PROXY").is_some()
}

/// 专用公网网页抓取命令：
/// 1. 复刻并强制执行 `validate_public_url` SSRF 校验；
/// 2. 在发起连接前通过 DNS 解析获取目标 IP 并二次校验均位于公网段，直连时绑定已校验 SocketAddr 防范 DNS Rebinding；
/// 3. 禁用自动重定向，逐跳重新执行 SSRF + DNS 校验；
/// 4. 严格执行 8 秒超时与 512 KB 响应体积上限。
#[tauri::command]
pub async fn fetch_public_url(
  url: String,
  headers: Option<HashMap<String, String>>,
) -> Result<PublicFetchResponse, String> {
  let mut current_url = validate_public_url(&url)?;
  let proxy_active = has_system_proxy();

  for _hop in 0..=MAX_REDIRECTS {
    let host = current_url
      .host_str()
      .ok_or_else(|| "missing host".to_string())?
      .trim_matches(|ch| ch == '[' || ch == ']')
      .to_string();
    let port = current_url.port_or_known_default().unwrap_or(443);

    // DNS 解析后二次校验目标 IP 不在私网段（防范 DNS Rebinding 绕过字符串检查）
    let mut pinned_addrs: Vec<SocketAddr> = Vec::new();
    let mut saw_fake_ip_under_proxy = false;
    if host.parse::<IpAddr>().is_err() {
      match tokio::time::timeout(
        Duration::from_secs(FETCH_TIMEOUT_SECS),
        lookup_host((host.as_str(), port)),
      )
      .await
      {
        Ok(Ok(addrs)) => {
          for addr in addrs {
            let ip = addr.ip();
            if !is_public_ip(ip, proxy_active) {
              return Err(format!("resolved private IP blocked: {ip}"));
            }
            if !is_public_ip(ip, false) {
              saw_fake_ip_under_proxy = true;
            }
            pinned_addrs.push(addr);
          }
          if pinned_addrs.is_empty() {
            return Err("dns resolution returned no addresses".to_string());
          }
        }
        Ok(Err(err)) => {
          if !proxy_active {
            return Err(format!("dns lookup failed: {err}"));
          }
        }
        Err(_) => return Err("dns lookup timed out".to_string()),
      }
    }

    let mut client_builder = reqwest::Client::builder()
      .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
      .redirect(reqwest::redirect::Policy::none());

    // 直连环境下固定已校验的 SocketAddr，彻底阻断 DNS Rebinding
    if !proxy_active && !saw_fake_ip_under_proxy && !pinned_addrs.is_empty() {
      client_builder = client_builder.resolve_to_addrs(&host, &pinned_addrs);
    }

    let client = client_builder
      .build()
      .map_err(|err| format!("http client init failed: {err}"))?;

    let mut req = client.get(current_url.clone());
    if let Some(ref map) = headers {
      for (k, v) in map {
        // 仅允许安全只读请求头，禁止注入敏感头
        let lower = k.to_ascii_lowercase();
        if lower == "accept" || lower == "user-agent" || lower == "accept-language" {
          req = req.header(k.as_str(), v.as_str());
        }
      }
    }

    let mut response = req
      .send()
      .await
      .map_err(|err| format!("request failed: {err}"))?;

    let status = response.status();
    if status.is_redirection() {
      let Some(location) = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
      else {
        return Err("redirect missing location".to_string());
      };
      let joined = current_url
        .join(location)
        .map_err(|_| "invalid redirect url".to_string())?;
      current_url = validate_public_url(joined.as_str())?;
      continue;
    }

    let content_type = response
      .headers()
      .get(reqwest::header::CONTENT_TYPE)
      .and_then(|v| v.to_str().ok())
      .unwrap_or("")
      .to_string();

    if !status.is_success() {
      return Ok(PublicFetchResponse {
        ok: false,
        status: status.as_u16(),
        content_type,
        text: String::new(),
      });
    }

    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = response
      .chunk()
      .await
      .map_err(|err| format!("read body failed: {err}"))?
    {
      let remaining = MAX_RAW_BYTES.saturating_sub(buf.len());
      if remaining == 0 {
        break;
      }
      if chunk.len() <= remaining {
        buf.extend_from_slice(&chunk);
      } else {
        buf.extend_from_slice(&chunk[..remaining]);
        break;
      }
    }

    let text = String::from_utf8_lossy(&buf).into_owned();
    return Ok(PublicFetchResponse {
      ok: true,
      status: status.as_u16(),
      content_type,
      text,
    });
  }

  Err("too many redirects".to_string())
}

#[cfg(test)]
mod tests {
  use super::{is_public_ip, validate_public_url};
  use std::net::IpAddr;

  #[test]
  fn blocks_private_and_special_urls() {
    let blocked = [
      "http://localhost:8080/secret",
      "http://foo.localhost/x",
      "http://printer.local/",
      "http://127.0.0.1/admin",
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://198.18.0.1/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[fc00::1]/",
      "http://[fe80::1]/",
      "https://user:pass@example.com/",
      "file:///C:/Windows/System32",
    ];
    for raw in blocked {
      assert!(validate_public_url(raw).is_err(), "expected blocked: {raw}");
    }
  }

  #[test]
  fn allows_public_urls_and_ips() {
    assert!(validate_public_url("https://github.com/haorantang1999/Light_Seek").is_ok());
    assert!(validate_public_url("https://8.8.8.8/").is_ok());
    assert!(is_public_ip("8.8.8.8".parse::<IpAddr>().unwrap(), false));
    assert!(!is_public_ip("127.0.0.1".parse::<IpAddr>().unwrap(), false));
    assert!(!is_public_ip("::ffff:10.0.0.1".parse::<IpAddr>().unwrap(), false));
  }
}

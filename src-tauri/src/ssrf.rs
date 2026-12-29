use once_cell::sync::Lazy;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use url::Url;

const DNS_OK_TTL: Duration = Duration::from_secs(300);
const DNS_ERR_TTL: Duration = Duration::from_secs(30);
const DNS_CACHE_MAX: usize = 1000;

#[derive(Clone)]
struct DnsCacheEntry {
    result: Result<(), String>,
    expires_at: Instant,
}

static DNS_CACHE: Lazy<Mutex<HashMap<String, DnsCacheEntry>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn parse_ipv4_obfuscated(host: &str) -> Option<Ipv4Addr> {
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return Some(ip);
    }
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Single integer (decimal or hex) e.g. 2130706433 / 0x7f000001
    if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        if !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()) {
            let val = u32::from_str_radix(hex, 16).ok()?;
            return Some(Ipv4Addr::from(val));
        }
    } else if trimmed.chars().all(|c| c.is_ascii_digit()) {
        if trimmed.len() > 1 && trimmed.starts_with('0') {
            let val = u32::from_str_radix(trimmed, 8).ok()?;
            return Some(Ipv4Addr::from(val));
        }
        let val = trimmed.parse::<u32>().ok()?;
        return Some(Ipv4Addr::from(val));
    }

    // Dotted shorthand / octal / hex parts e.g. 127.1 or 0177.0.0.1
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() >= 2 && parts.len() <= 4 {
        let mut vals = Vec::with_capacity(parts.len());
        for p in &parts {
            if p.is_empty() {
                return None;
            }
            let v = if let Some(h) = p.strip_prefix("0x").or_else(|| p.strip_prefix("0X")) {
                u32::from_str_radix(h, 16).ok()?
            } else if p.len() > 1 && p.starts_with('0') && p.chars().all(|c| matches!(c, '0'..='7')) {
                u32::from_str_radix(p, 8).ok()?
            } else if p.chars().all(|c| c.is_ascii_digit()) {
                p.parse::<u32>().ok()?
            } else {
                return None;
            };
            vals.push(v);
        }
        let addr = match vals.as_slice() {
            [a, b] if *a <= 255 && *b <= 0x00ff_ffff => (a << 24) | b,
            [a, b, c] if *a <= 255 && *b <= 255 && *c <= 0xffff => (a << 24) | (b << 16) | c,
            [a, b, c, d] if *a <= 255 && *b <= 255 && *c <= 255 && *d <= 255 => {
                (a << 24) | (b << 16) | (c << 8) | d
            }
            _ => return None,
        };
        return Some(Ipv4Addr::from(addr));
    }
    None
}

pub fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10 (CGNAT), 127.0.0.0/8, 169.254.0.0/16,
    // 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4+, multicast/reserved
    o[0] == 0
        || o[0] == 10
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || o[0] == 127
        || (o[0] == 169 && o[1] == 254)
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        || (o[0] == 192 && o[1] == 168)
        || (o[0] == 192 && o[1] == 0 && (o[2] == 0 || o[2] == 2))
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || o[0] >= 224
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

pub fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(mapped);
    }
    if let Some(compat) = ip.to_ipv4() {
        if !ip.is_unspecified() && !ip.is_loopback() && ip.segments()[..6] == [0, 0, 0, 0, 0, 0] {
            return is_blocked_ipv4(compat);
        }
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // ULA fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
}

pub fn validate_url_sync(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        s => return Err(format!("Blocked URL scheme: {s}")),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL userinfo is not allowed".to_string());
    }
    let host_raw = parsed
        .host_str()
        .ok_or_else(|| "URL missing host".to_string())?;
    let host = host_raw.trim_end_matches('.').to_lowercase();

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "metadata.google.internal"
    {
        return Err(format!("Blocked internal hostname: {host}"));
    }

    if host.starts_with('[') && host.ends_with(']') {
        let inner = &host[1..host.len() - 1];
        if let Ok(v6) = inner.parse::<Ipv6Addr>() {
            if is_blocked_ipv6(v6) {
                return Err(format!("Blocked internal IPv6: {v6}"));
            }
            return Ok(parsed);
        }
    }
    if let Ok(v6) = host.parse::<Ipv6Addr>() {
        if is_blocked_ipv6(v6) {
            return Err(format!("Blocked internal IPv6: {v6}"));
        }
        return Ok(parsed);
    }
    if let Some(v4) = parse_ipv4_obfuscated(&host) {
        if is_blocked_ipv4(v4) {
            return Err(format!("Blocked internal IPv4: {v4}"));
        }
        return Ok(parsed);
    }
    Ok(parsed)
}

pub async fn validate_url_with_dns(raw: &str) -> Result<Url, String> {
    let parsed = validate_url_sync(raw)?;
    let host = parsed
        .host_str()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_lowercase();

    if host.starts_with('[')
        || host.parse::<Ipv6Addr>().is_ok()
        || parse_ipv4_obfuscated(&host).is_some()
    {
        return Ok(parsed);
    }

    let now = Instant::now();
    if let Ok(mut cache) = DNS_CACHE.lock() {
        if let Some(entry) = cache.get(&host) {
            if entry.expires_at > now {
                return entry.result.clone().map(|()| parsed);
            }
            cache.remove(&host);
        }
    }

    let port = parsed.port_or_known_default().unwrap_or(80);
    let host_for_lookup = host.clone();
    let lookup_res = match tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::lookup_host((host_for_lookup.as_str(), port)),
    )
    .await
    {
        Ok(res) => res,
        Err(_) => {
            return Err(format!("DNS resolution timeout for {host}"));
        }
    };
    let check_res: Result<(), String> = match lookup_res {
        Ok(addrs) => {
            let addrs: Vec<_> = addrs.collect();
            if addrs.is_empty() {
                Err(format!("DNS returned no records for {host}"))
            } else {
                let mut err = None;
                for sa in addrs {
                    if is_blocked_ip(sa.ip()) {
                        err = Some(format!("Blocked resolved internal IP: {}", sa.ip()));
                        break;
                    }
                }
                match err {
                    Some(msg) => Err(msg),
                    None => Ok(()),
                }
            }
        }
        Err(e) => Err(format!("DNS resolution failed for {host}: {e}")),
    };

    if let Ok(mut cache) = DNS_CACHE.lock() {
        if cache.len() >= DNS_CACHE_MAX {
            cache.retain(|_, v| v.expires_at > now);
            if cache.len() >= DNS_CACHE_MAX {
                if let Some(first_key) = cache.keys().next().cloned() {
                    cache.remove(&first_key);
                }
            }
        }
        let ttl = if check_res.is_ok() { DNS_OK_TTL } else { DNS_ERR_TTL };
        cache.insert(
            host,
            DnsCacheEntry {
                result: check_res.clone(),
                expires_at: now + ttl,
            },
        );
    }

    check_res.map(|()| parsed)
}

pub fn decode_proxy_url_param(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() > 8
        && (trimmed[..7].eq_ignore_ascii_case("http%3a")
            || trimmed[..8].eq_ignore_ascii_case("https%3a"))
    {
        percent_encoding::percent_decode_str(trimmed)
            .decode_utf8()
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| trimmed.to_string())
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_internal_and_obfuscated_urls() {
        let blocked = [
            "http://127.0.0.1/secret",
            "http://127.1/secret",
            "http://2130706433/secret",
            "http://0x7f000001/secret",
            "http://0177.0.0.1/secret",
            "http://10.0.0.1/admin",
            "http://172.16.0.1/internal",
            "http://192.168.1.1/router",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/cgnat",
            "http://0.0.0.0/",
            "http://localhost:3000/api/health",
            "http://sub.localhost/",
            "http://metadata.google.internal/",
            "http://[::1]:3000/",
            "http://[::ffff:127.0.0.1]/",
            "http://[fc00::1]/",
            "http://[fe80::1]/",
            "file:///etc/passwd",
            "http://user:pass@example.com/",
        ];
        for url in blocked {
            assert!(validate_url_sync(url).is_err(), "should block {url}");
        }
    }

    #[test]
    fn allows_public_urls() {
        assert!(validate_url_sync("https://example.com/playlist.m3u8").is_ok());
        assert!(validate_url_sync("http://8.8.8.8/stream.ts").is_ok());
        assert!(validate_url_sync("https://[2606:4700:4700::1111]/").is_ok());
    }
}

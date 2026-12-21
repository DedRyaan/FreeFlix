use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::Client;
use serde::Deserialize;

#[derive(Clone)]
struct CachedDnsEntry {
    ips: Vec<IpAddr>,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct DohResponse {
    #[serde(rename = "Status")]
    status: Option<u32>,
    #[serde(rename = "Answer")]
    answer: Option<Vec<DohAnswer>>,
}

#[derive(Debug, Deserialize)]
struct DohAnswer {
    #[serde(rename = "type")]
    record_type: u32,
    #[serde(rename = "TTL")]
    ttl: Option<u64>,
    data: String,
}

/// Built-in DNS-over-HTTPS (DoH) resolver for `reqwest::Client`.
///
/// Queries Cloudflare (`1.1.1.1`, `1.0.0.1`) and Google (`8.8.8.8`) over HTTPS
/// using IP-literal endpoints so ISP DNS poisoning/blocking is bypassed without
/// depending on system DNS. Falls back cleanly to system DNS if DoH is disabled
/// or unreachable.
#[derive(Clone)]
pub struct DohResolver {
    enabled: Arc<AtomicBool>,
    bootstrap_http: Client,
    cache: Arc<Mutex<HashMap<String, CachedDnsEntry>>>,
}

impl DohResolver {
    pub fn new(enabled: bool) -> Self {
        let bootstrap_http = Client::builder()
            .pool_max_idle_per_host(4)
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            enabled: Arc::new(AtomicBool::new(enabled)),
            bootstrap_http,
            cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn clear_cache(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            guard.clear();
        }
    }

    /// Resolve a domain name to IP addresses using DoH (with TTL cache),
    /// falling back to system DNS when disabled or offline.
    pub async fn resolve_ips(&self, host: &str) -> Result<Vec<IpAddr>, String> {
        self.resolve_ips_mode(host, false).await
    }

    /// Force DoH resolution regardless of global `doh_enabled` flag (used by ISP Bypass Tunnel).
    pub async fn resolve_ips_force_doh(&self, host: &str) -> Result<Vec<IpAddr>, String> {
        self.resolve_ips_mode(host, true).await
    }

    async fn resolve_ips_mode(&self, host: &str, force_doh: bool) -> Result<Vec<IpAddr>, String> {
        let trimmed = host.trim().trim_end_matches('.');
        if trimmed.eq_ignore_ascii_case("localhost") {
            return Ok(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]);
        }
        if let Ok(ip) = trimmed.parse::<IpAddr>() {
            return Ok(vec![ip]);
        }

        if force_doh || self.is_enabled() {
            if let Some(cached) = self.get_cached(trimmed) {
                return Ok(cached);
            }

            if let Some((ips, ttl)) = self.query_doh_providers(trimmed).await {
                self.put_cached(trimmed, ips.clone(), ttl);
                return Ok(ips);
            }
        }

        // System DNS fallback
        let addrs = tokio::net::lookup_host((trimmed, 0))
            .await
            .map_err(|e| format!("DNS lookup failed for {trimmed}: {e}"))?;
        let ips: Vec<IpAddr> = addrs.map(|sa| sa.ip()).collect();
        if ips.is_empty() {
            Err(format!("No DNS records returned for {trimmed}"))
        } else {
            Ok(ips)
        }
    }

    fn get_cached(&self, host: &str) -> Option<Vec<IpAddr>> {
        let mut guard = self.cache.lock().ok()?;
        let key = host.to_ascii_lowercase();
        if let Some(entry) = guard.get(&key) {
            if Instant::now() < entry.expires_at {
                return Some(entry.ips.clone());
            }
            guard.remove(&key);
        }
        None
    }

    fn put_cached(&self, host: &str, ips: Vec<IpAddr>, ttl_secs: u64) {
        if let Ok(mut guard) = self.cache.lock() {
            if guard.len() > 512 {
                let now = Instant::now();
                guard.retain(|_, v| v.expires_at > now);
                if guard.len() > 512 {
                    guard.clear();
                }
            }
            guard.insert(
                host.to_ascii_lowercase(),
                CachedDnsEntry {
                    ips,
                    expires_at: Instant::now() + Duration::from_secs(ttl_secs.clamp(60, 3600)),
                },
            );
        }
    }

    async fn query_doh_providers(&self, host: &str) -> Option<(Vec<IpAddr>, u64)> {
        let endpoints = [
            "https://1.1.1.1/dns-query",
            "https://1.0.0.1/dns-query",
            "https://8.8.8.8/resolve",
            "https://9.9.9.9:5053/dns-query",
        ];

        let futures: Vec<_> = endpoints
            .into_iter()
            .map(|endpoint| {
                let this = self.clone();
                let host_owned = host.to_string();
                Box::pin(async move {
                    this.query_single_doh(endpoint, &host_owned)
                        .await
                        .ok_or(())
                })
            })
            .collect();

        futures_util::future::select_ok(futures)
            .await
            .ok()
            .map(|(res, _rest)| res)
    }

    async fn query_single_doh(&self, endpoint: &str, host: &str) -> Option<(Vec<IpAddr>, u64)> {
        let resp = self
            .bootstrap_http
            .get(endpoint)
            .query(&[("name", host), ("type", "A")])
            .header("Accept", "application/dns-json")
            .timeout(Duration::from_millis(2500))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let payload: DohResponse = resp.json().await.ok()?;
        if payload.status.unwrap_or(0) != 0 {
            return None;
        }

        let mut ips = Vec::new();
        let mut min_ttl = 300_u64;

        for ans in payload.answer.unwrap_or_default() {
            // A = 1, AAAA = 28
            if ans.record_type != 1 && ans.record_type != 28 {
                continue;
            }
            if let Ok(ip) = ans.data.trim().parse::<IpAddr>() {
                // Ignore sinkhole / unspecified / loopback responses from external queries
                if ip.is_unspecified() || ip.is_loopback() {
                    continue;
                }
                if !ips.contains(&ip) {
                    ips.push(ip);
                }
                if let Some(t) = ans.ttl {
                    min_ttl = min_ttl.min(t.max(60));
                }
            }
        }

        if ips.is_empty() {
            None
        } else {
            Some((ips, min_ttl))
        }
    }
}

impl Resolve for DohResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let resolver = self.clone();
        Box::pin(async move {
            let ips = resolver
                .resolve_ips(&host)
                .await
                .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { e.into() })?;
            let addrs: Addrs = Box::new(ips.into_iter().map(|ip| SocketAddr::new(ip, 0)));
            Ok(addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_doh_json_and_filters_sinkhole_ips() {
        let raw = r#"{
            "Status": 0,
            "Answer": [
                {"name": "example.com.", "type": 5, "TTL": 300, "data": "cdn.example.com."},
                {"name": "cdn.example.com.", "type": 1, "TTL": 120, "data": "0.0.0.0"},
                {"name": "cdn.example.com.", "type": 1, "TTL": 180, "data": "104.21.10.20"}
            ]
        }"#;
        let parsed: DohResponse = serde_json::from_str(raw).unwrap();
        let valid: Vec<IpAddr> = parsed
            .answer
            .unwrap()
            .into_iter()
            .filter(|a| a.record_type == 1 || a.record_type == 28)
            .filter_map(|a| a.data.parse::<IpAddr>().ok())
            .filter(|ip| !ip.is_unspecified() && !ip.is_loopback())
            .collect();
        assert_eq!(valid, vec!["104.21.10.20".parse::<IpAddr>().unwrap()]);
    }

    #[tokio::test]
    async fn resolves_localhost_and_ip_literals_immediately() {
        let r = DohResolver::new(true);
        assert_eq!(
            r.resolve_ips("localhost").await.unwrap(),
            vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]
        );
        assert_eq!(
            r.resolve_ips("127.0.0.1").await.unwrap(),
            vec!["127.0.0.1".parse::<IpAddr>().unwrap()]
        );
    }
}

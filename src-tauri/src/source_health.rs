use crate::models::SourceHealthSnapshot;
use chrono::Utc;
use std::collections::HashMap;
use std::sync::Mutex;

const FAILURE_THRESHOLD: u32 = 3;
const COOLDOWNS_MS: [i64; 3] = [
    5 * 60 * 1000,
    15 * 60 * 1000,
    30 * 60 * 1000,
];

#[derive(Debug, Clone)]
struct Record {
    key: String,
    name: String,
    ok_count: u64,
    fail_count: u64,
    consecutive_failures: u32,
    avg_latency_ms: u64,
    last_latency_ms: Option<u64>,
    last_ok_at: Option<i64>,
    last_fail_at: Option<i64>,
    last_error: Option<String>,
    last_status_code: Option<u16>,
    circuit_open_until: i64,
    circuit_trips: u32,
}

impl Record {
    fn new(key: String, name: String) -> Self {
        Self {
            key,
            name,
            ok_count: 0,
            fail_count: 0,
            consecutive_failures: 0,
            avg_latency_ms: 0,
            last_latency_ms: None,
            last_ok_at: None,
            last_fail_at: None,
            last_error: None,
            last_status_code: None,
            circuit_open_until: 0,
            circuit_trips: 0,
        }
    }

    fn to_snapshot(&self, now_ms: i64) -> SourceHealthSnapshot {
        let remaining_ms = (self.circuit_open_until - now_ms).max(0);
        let state = if remaining_ms > 0 {
            "open"
        } else if self.consecutive_failures > 0 {
            "degraded"
        } else if self.ok_count > 0 {
            "healthy"
        } else {
            "unknown"
        };
        SourceHealthSnapshot {
            key: self.key.clone(),
            name: self.name.clone(),
            state: state.to_string(),
            ok_count: self.ok_count,
            fail_count: self.fail_count,
            consecutive_failures: self.consecutive_failures,
            avg_latency_ms: self.avg_latency_ms,
            last_latency_ms: self.last_latency_ms,
            last_ok_at: self.last_ok_at,
            last_fail_at: self.last_fail_at,
            last_error: self.last_error.clone(),
            last_status_code: self.last_status_code,
            circuit_open_until: self.circuit_open_until,
            circuit_trips: self.circuit_trips,
            cooldown_remaining_sec: (remaining_ms + 999) / 1000,
        }
    }
}

pub struct SourceHealthTracker {
    records: Mutex<HashMap<String, Record>>,
}

impl Default for SourceHealthTracker {
    fn default() -> Self {
        Self {
            records: Mutex::new(HashMap::new()),
        }
    }
}

impl SourceHealthTracker {
    pub fn is_circuit_open(&self, key: &str) -> bool {
        self.is_circuit_open_at(key, Utc::now().timestamp_millis())
    }

    pub fn is_circuit_open_at(&self, key: &str, now_ms: i64) -> bool {
        self.records
            .lock()
            .ok()
            .and_then(|m| m.get(key).map(|r| r.circuit_open_until > now_ms))
            .unwrap_or(false)
    }

    pub fn record_success(&self, key: &str, name: &str, latency_ms: u64) {
        self.record_success_at(key, name, latency_ms, Utc::now().timestamp_millis());
    }

    pub fn record_success_at(&self, key: &str, name: &str, latency_ms: u64, now_ms: i64) {
        if let Ok(mut map) = self.records.lock() {
            let rec = map
                .entry(key.to_string())
                .or_insert_with(|| Record::new(key.to_string(), name.to_string()));
            if !name.is_empty() && rec.name.is_empty() {
                rec.name = name.to_string();
            }
            rec.ok_count += 1;
            rec.consecutive_failures = 0;
            rec.circuit_open_until = 0;
            rec.circuit_trips = 0;
            rec.last_latency_ms = Some(latency_ms);
            rec.avg_latency_ms = if rec.ok_count == 1 {
                latency_ms
            } else {
                ((rec.avg_latency_ms as f64) * 0.7 + (latency_ms as f64) * 0.3).round() as u64
            };
            rec.last_ok_at = Some(now_ms);
            rec.last_error = None;
            rec.last_status_code = Some(200);
        }
    }

    pub fn record_failure(
        &self,
        key: &str,
        name: &str,
        error: &str,
        status_code: Option<u16>,
        latency_ms: Option<u64>,
    ) {
        self.record_failure_at(
            key,
            name,
            error,
            status_code,
            latency_ms,
            Utc::now().timestamp_millis(),
        );
    }

    pub fn record_failure_at(
        &self,
        key: &str,
        name: &str,
        error: &str,
        status_code: Option<u16>,
        latency_ms: Option<u64>,
        now_ms: i64,
    ) {
        if let Ok(mut map) = self.records.lock() {
            let rec = map
                .entry(key.to_string())
                .or_insert_with(|| Record::new(key.to_string(), name.to_string()));
            if !name.is_empty() && rec.name.is_empty() {
                rec.name = name.to_string();
            }
            rec.fail_count += 1;
            rec.consecutive_failures += 1;
            rec.last_fail_at = Some(now_ms);
            rec.last_error = Some(error.chars().take(200).collect());
            if status_code.is_some() {
                rec.last_status_code = status_code;
            }
            if latency_ms.is_some() {
                rec.last_latency_ms = latency_ms;
            }
            if rec.consecutive_failures >= FAILURE_THRESHOLD {
                rec.circuit_trips += 1;
                let idx = ((rec.circuit_trips - 1) as usize).min(COOLDOWNS_MS.len() - 1);
                rec.circuit_open_until = now_ms + COOLDOWNS_MS[idx];
            }
        }
    }

    pub fn get_snapshot(&self, key: &str, fallback_name: &str) -> SourceHealthSnapshot {
        let now_ms = Utc::now().timestamp_millis();
        self.records
            .lock()
            .ok()
            .and_then(|m| m.get(key).map(|r| r.to_snapshot(now_ms)))
            .unwrap_or_else(|| SourceHealthSnapshot {
                key: key.to_string(),
                name: fallback_name.to_string(),
                state: "unknown".to_string(),
                ok_count: 0,
                fail_count: 0,
                consecutive_failures: 0,
                avg_latency_ms: 0,
                last_latency_ms: None,
                last_ok_at: None,
                last_fail_at: None,
                last_error: None,
                last_status_code: None,
                circuit_open_until: 0,
                circuit_trips: 0,
                cooldown_remaining_sec: 0,
            })
    }

    pub fn reset(&self, key: Option<&str>) {
        if let Ok(mut map) = self.records.lock() {
            match key {
                Some(k) => {
                    map.remove(k);
                }
                None => map.clear(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn circuit_breaker_lifecycle() {
        let t = SourceHealthTracker::default();
        let t0 = 1_000_000;
        t.record_failure_at("s1", "S1", "timeout", None, None, t0);
        t.record_failure_at("s1", "S1", "timeout", None, None, t0 + 10);
        assert!(!t.is_circuit_open_at("s1", t0 + 20));
        t.record_failure_at("s1", "S1", "HTTP 502", Some(502), Some(800), t0 + 30);
        assert!(t.is_circuit_open_at("s1", t0 + 100));
        assert!(!t.is_circuit_open_at("s1", t0 + 5 * 60 * 1000 + 100));
        t.record_success_at("s1", "S1", 120, t0 + 5 * 60 * 1000 + 200);
        assert!(!t.is_circuit_open_at("s1", t0 + 5 * 60 * 1000 + 300));
        let snap = t.get_snapshot("s1", "S1");
        assert_eq!(snap.state, "healthy");
        assert_eq!(snap.consecutive_failures, 0);
    }
}

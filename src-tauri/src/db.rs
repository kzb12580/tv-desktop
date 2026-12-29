use crate::models::{FavoriteItem, PlayRecord, Settings, SkipConfig, SourceEntry};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("打开数据库失败: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")
            .map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sources (
                key TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                api TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                is_adult INTEGER NOT NULL DEFAULT 0,
                disabled INTEGER NOT NULL DEFAULT 0,
                origin TEXT NOT NULL DEFAULT 'custom',
                latency_ms INTEGER
            );

            CREATE TABLE IF NOT EXISTS play_records (
                storage_key TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                video_id TEXT NOT NULL,
                title TEXT NOT NULL,
                source_name TEXT NOT NULL,
                cover TEXT NOT NULL DEFAULT '',
                ep_index INTEGER NOT NULL DEFAULT 0,
                total_episodes INTEGER NOT NULL DEFAULT 0,
                play_time REAL NOT NULL DEFAULT 0,
                total_time REAL NOT NULL DEFAULT 0,
                year TEXT NOT NULL DEFAULT '',
                save_time INTEGER NOT NULL,
                search_title TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS favorites (
                storage_key TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                video_id TEXT NOT NULL,
                title TEXT NOT NULL,
                source_name TEXT NOT NULL,
                cover TEXT NOT NULL DEFAULT '',
                year TEXT NOT NULL DEFAULT '',
                total_episodes INTEGER NOT NULL DEFAULT 0,
                save_time INTEGER NOT NULL,
                search_title TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS search_history (
                keyword TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS skip_configs (
                storage_key TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                video_id TEXT NOT NULL,
                intro_sec REAL NOT NULL DEFAULT 0,
                outro_sec REAL NOT NULL DEFAULT 0
            );
            "#,
        )
        .map_err(|e| format!("初始化数据库结构失败: {e}"))?;
        Ok(())
    }

    pub fn storage_key(source: &str, video_id: &str) -> String {
        format!("{source}+{video_id}")
    }

    // ---------- Settings ----------
    pub fn get_settings(&self) -> Result<Settings, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let raw: Option<String> = conn
            .query_row("SELECT value FROM settings WHERE key = 'app'", [], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(json) = raw {
            Ok(serde_json::from_str(&json).unwrap_or_default())
        } else {
            Ok(Settings::default())
        }
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('app', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- Sources ----------
    pub fn list_sources(&self) -> Result<Vec<SourceEntry>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT key, name, api, detail, is_adult, disabled, origin, latency_ms
                 FROM sources
                 ORDER BY is_adult ASC, disabled ASC, COALESCE(latency_ms, 999999) ASC, name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let lat: Option<i64> = r.get(7)?;
                Ok(SourceEntry {
                    key: r.get(0)?,
                    name: r.get(1)?,
                    api: r.get(2)?,
                    detail: r.get(3)?,
                    is_adult: r.get::<_, i64>(4)? != 0,
                    disabled: r.get::<_, i64>(5)? != 0,
                    origin: r.get(6)?,
                    latency_ms: lat.map(|v| v.max(0) as u64),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn save_source(&self, s: &SourceEntry) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO sources (key, name, api, detail, is_adult, disabled, origin, latency_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(key) DO UPDATE SET
               name = excluded.name,
               api = excluded.api,
               detail = excluded.detail,
               is_adult = excluded.is_adult,
               disabled = excluded.disabled,
               origin = excluded.origin,
               latency_ms = excluded.latency_ms",
            params![
                s.key,
                s.name,
                s.api,
                s.detail,
                s.is_adult as i64,
                s.disabled as i64,
                s.origin,
                s.latency_ms.map(|v| v as i64)
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 合并订阅源：保留已有源的 disabled 状态！
    pub fn merge_subscription_sources(
        &self,
        incoming: &[SourceEntry],
    ) -> Result<(usize, usize, usize), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut added = 0usize;
        let mut updated = 0usize;

        for s in incoming {
            let exists: Option<i64> = tx
                .query_row("SELECT disabled FROM sources WHERE key = ?1", params![s.key], |r| {
                    r.get(0)
                })
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(prev_disabled) = exists {
                tx.execute(
                    "UPDATE sources SET name=?2, api=?3, detail=?4, is_adult=?5, origin='subscription',
                     disabled=?6, latency_ms=COALESCE(?7, latency_ms) WHERE key=?1",
                    params![
                        s.key,
                        s.name,
                        s.api,
                        s.detail,
                        s.is_adult as i64,
                        prev_disabled,
                        s.latency_ms.map(|v| v as i64)
                    ],
                )
                .map_err(|e| e.to_string())?;
                updated += 1;
            } else {
                tx.execute(
                    "INSERT INTO sources (key, name, api, detail, is_adult, disabled, origin, latency_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, 0, 'subscription', ?6)",
                    params![
                        s.key,
                        s.name,
                        s.api,
                        s.detail,
                        s.is_adult as i64,
                        s.latency_ms.map(|v| v as i64)
                    ],
                )
                .map_err(|e| e.to_string())?;
                added += 1;
            }
        }

        let total: i64 = tx
            .query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok((added, updated, total as usize))
    }

    pub fn set_source_disabled(&self, key: &str, disabled: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE sources SET disabled = ?2 WHERE key = ?1",
            params![key, disabled as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn batch_disable_sources(&self, keys: &[String], disabled: bool) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut count = 0usize;
        for k in keys {
            count += tx
                .execute(
                    "UPDATE sources SET disabled = ?2 WHERE key = ?1",
                    params![k, disabled as i64],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    pub fn delete_source(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM sources WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_sources(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM sources", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- Play Records ----------
    pub fn list_play_records(&self) -> Result<Vec<PlayRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT source, video_id, title, source_name, cover, ep_index, total_episodes,
                        play_time, total_time, year, save_time, search_title
                 FROM play_records ORDER BY save_time DESC LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(PlayRecord {
                    source: r.get(0)?,
                    video_id: r.get(1)?,
                    title: r.get(2)?,
                    source_name: r.get(3)?,
                    cover: r.get(4)?,
                    ep_index: r.get::<_, i64>(5)? as usize,
                    total_episodes: r.get::<_, i64>(6)? as usize,
                    play_time: r.get(7)?,
                    total_time: r.get(8)?,
                    year: r.get(9)?,
                    save_time: r.get(10)?,
                    search_title: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn save_play_record(&self, rec: &PlayRecord) -> Result<(), String> {
        let key = Self::storage_key(&rec.source, &rec.video_id);
        let ts = if rec.save_time > 0 {
            rec.save_time
        } else {
            Utc::now().timestamp_millis()
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO play_records
             (storage_key, source, video_id, title, source_name, cover, ep_index, total_episodes,
              play_time, total_time, year, save_time, search_title)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(storage_key) DO UPDATE SET
              title = excluded.title,
              source_name = excluded.source_name,
              cover = excluded.cover,
              ep_index = excluded.ep_index,
              total_episodes = excluded.total_episodes,
              play_time = excluded.play_time,
              total_time = excluded.total_time,
              year = excluded.year,
              save_time = excluded.save_time,
              search_title = excluded.search_title",
            params![
                key,
                rec.source,
                rec.video_id,
                rec.title,
                rec.source_name,
                rec.cover,
                rec.ep_index as i64,
                rec.total_episodes as i64,
                rec.play_time,
                rec.total_time,
                rec.year,
                ts,
                rec.search_title
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_play_record(&self, source: &str, video_id: &str) -> Result<(), String> {
        let key = Self::storage_key(source, video_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM play_records WHERE storage_key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_play_records(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM play_records", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- Favorites ----------
    pub fn list_favorites(&self) -> Result<Vec<FavoriteItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT source, video_id, title, source_name, cover, year, total_episodes, save_time, search_title
                 FROM favorites ORDER BY save_time DESC LIMIT 500",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FavoriteItem {
                    source: r.get(0)?,
                    video_id: r.get(1)?,
                    title: r.get(2)?,
                    source_name: r.get(3)?,
                    cover: r.get(4)?,
                    year: r.get(5)?,
                    total_episodes: r.get::<_, i64>(6)? as usize,
                    save_time: r.get(7)?,
                    search_title: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn save_favorite(&self, fav: &FavoriteItem) -> Result<(), String> {
        let key = Self::storage_key(&fav.source, &fav.video_id);
        let ts = if fav.save_time > 0 {
            fav.save_time
        } else {
            Utc::now().timestamp_millis()
        };
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO favorites
             (storage_key, source, video_id, title, source_name, cover, year, total_episodes, save_time, search_title)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(storage_key) DO UPDATE SET
              title = excluded.title,
              source_name = excluded.source_name,
              cover = excluded.cover,
              year = excluded.year,
              total_episodes = excluded.total_episodes,
              save_time = excluded.save_time,
              search_title = excluded.search_title",
            params![
                key,
                fav.source,
                fav.video_id,
                fav.title,
                fav.source_name,
                fav.cover,
                fav.year,
                fav.total_episodes as i64,
                ts,
                fav.search_title
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_favorite(&self, source: &str, video_id: &str) -> Result<(), String> {
        let key = Self::storage_key(source, video_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM favorites WHERE storage_key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_favorites(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM favorites", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- Search History ----------
    pub fn list_search_history(&self) -> Result<Vec<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT keyword FROM search_history ORDER BY created_at DESC LIMIT 20")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn add_search_history(&self, keyword: &str) -> Result<(), String> {
        let trimmed = keyword.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let now = Utc::now().timestamp_millis();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO search_history (keyword, created_at) VALUES (?1, ?2)
             ON CONFLICT(keyword) DO UPDATE SET created_at = excluded.created_at",
            params![trimmed, now],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_search_history(&self, keyword: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM search_history WHERE keyword = ?1", params![keyword])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_search_history(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM search_history", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---------- Skip Configs ----------
    pub fn get_skip_config(&self, source: &str, video_id: &str) -> Result<Option<SkipConfig>, String> {
        let key = Self::storage_key(source, video_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT source, video_id, intro_sec, outro_sec FROM skip_configs WHERE storage_key = ?1",
            params![key],
            |r| {
                Ok(SkipConfig {
                    source: r.get(0)?,
                    video_id: r.get(1)?,
                    intro_sec: r.get(2)?,
                    outro_sec: r.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn save_skip_config(&self, cfg: &SkipConfig) -> Result<(), String> {
        let key = Self::storage_key(&cfg.source, &cfg.video_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO skip_configs (storage_key, source, video_id, intro_sec, outro_sec)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(storage_key) DO UPDATE SET
               intro_sec = excluded.intro_sec,
               outro_sec = excluded.outro_sec",
            params![key, cfg.source, cfg.video_id, cfg.intro_sec, cfg.outro_sec],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_skip_config(&self, source: &str, video_id: &str) -> Result<(), String> {
        let key = Self::storage_key(source, video_id);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM skip_configs WHERE storage_key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn counts(&self) -> Result<(usize, usize, usize), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let pr: i64 = conn
            .query_row("SELECT COUNT(*) FROM play_records", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let fav: i64 = conn
            .query_row("SELECT COUNT(*) FROM favorites", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let hist: i64 = conn
            .query_row("SELECT COUNT(*) FROM search_history", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok((pr as usize, fav as usize, hist as usize))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_crud_and_merge_preserves_disabled() {
        let db = Database::open_in_memory().unwrap();
        let s1 = SourceEntry {
            key: "a".into(),
            name: "A".into(),
            api: "https://a.example/vod".into(),
            detail: "".into(),
            is_adult: false,
            disabled: false,
            origin: "custom".into(),
            latency_ms: Some(120),
        };
        db.save_source(&s1).unwrap();
        db.set_source_disabled("a", true).unwrap();

        let (added, updated, total) = db
            .merge_subscription_sources(&[
                SourceEntry {
                    key: "a".into(),
                    name: "A-New".into(),
                    api: "https://a.example/vod".into(),
                    detail: "https://a.example".into(),
                    is_adult: false,
                    disabled: false,
                    origin: "subscription".into(),
                    latency_ms: None,
                },
                SourceEntry {
                    key: "b".into(),
                    name: "B".into(),
                    api: "https://b.example/vod".into(),
                    detail: "".into(),
                    is_adult: true,
                    disabled: false,
                    origin: "subscription".into(),
                    latency_ms: Some(200),
                },
            ])
            .unwrap();
        assert_eq!((added, updated, total), (1, 1, 2));
        let sources = db.list_sources().unwrap();
        let a = sources.iter().find(|x| x.key == "a").unwrap();
        assert!(a.disabled, "merge must preserve disabled=true");
        assert_eq!(a.name, "A-New");

        // Play record + skip config + history
        db.save_play_record(&PlayRecord {
            source: "a".into(),
            video_id: "123+456".into(),
            title: "Test".into(),
            source_name: "A".into(),
            cover: "".into(),
            ep_index: 2,
            total_episodes: 10,
            play_time: 65.5,
            total_time: 2400.0,
            year: "2026".into(),
            save_time: 100,
            search_title: "Test".into(),
        })
        .unwrap();
        assert_eq!(db.list_play_records().unwrap()[0].video_id, "123+456");

        db.save_skip_config(&SkipConfig {
            source: "a".into(),
            video_id: "123+456".into(),
            intro_sec: 90.0,
            outro_sec: 120.0,
        })
        .unwrap();
        assert_eq!(
            db.get_skip_config("a", "123+456").unwrap().unwrap().intro_sec,
            90.0
        );
    }
}

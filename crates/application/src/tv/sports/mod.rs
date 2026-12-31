//! Cached `$0` public ESPN sports feeds (PGA, NFL, CFB, NBA, MLB, NHL) + program resolver.

pub mod parser;
pub mod resolver;

pub use parser::{
    GolfLeaderboardView, GolfPlayerRow, LeagueTickerItem, SportsGameView,
    parse_espn_golf_leaderboard, parse_espn_team_scoreboard,
};
pub use resolver::resolve_program_and_profile;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::sync::RwLock;

const CACHE_TTL: Duration = Duration::from_secs(20);
const FETCH_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone)]
struct CachedFeed<T> {
    data: Option<T>,
    fetched_at: Option<Instant>,
}

impl<T> Default for CachedFeed<T> {
    fn default() -> Self {
        Self {
            data: None,
            fetched_at: None,
        }
    }
}

#[derive(Clone)]
pub struct SportsFeedEngine {
    http: reqwest::Client,
    golf_cache: Arc<RwLock<CachedFeed<GolfLeaderboardView>>>,
    league_cache: Arc<RwLock<HashMap<String, CachedFeed<Vec<SportsGameView>>>>>,
}

impl Default for SportsFeedEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SportsFeedEngine {
    #[must_use]
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .user_agent("SentinelTV/0.1")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http,
            golf_cache: Arc::new(RwLock::new(CachedFeed::default())),
            league_cache: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    #[must_use]
    pub fn espn_url_for_league(league: &str) -> Option<&'static str> {
        match league.trim().to_ascii_uppercase().as_str() {
            "PGA" => Some("https://site.api.espn.com/apis/site/v2/sports/golf/pga/scoreboard"),
            "NFL" => Some("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard"),
            "CFB" => Some(
                "https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard",
            ),
            "NBA" => {
                Some("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard")
            }
            "MLB" => Some("https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard"),
            "NHL" => Some("https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard"),
            _ => None,
        }
    }

    pub async fn get_pga_leaderboard(&self) -> Option<GolfLeaderboardView> {
        let stale = {
            let guard = self.golf_cache.read().await;
            if let Some(ts) = guard.fetched_at
                && ts.elapsed() < CACHE_TTL
            {
                return guard.data.clone();
            }
            guard.data.clone()
        };

        let url = Self::espn_url_for_league("PGA")?;
        if let Ok(resp) = self.http.get(url).send().await
            && resp.status().is_success()
            && let Ok(val) = resp.json::<Value>().await
            && let Some(parsed) = parse_espn_golf_leaderboard(&val)
        {
            let mut guard = self.golf_cache.write().await;
            guard.data = Some(parsed.clone());
            guard.fetched_at = Some(Instant::now());
            return Some(parsed);
        }
        stale
    }

    pub async fn get_league_games(&self, league: &str) -> Vec<SportsGameView> {
        let code = league.trim().to_ascii_uppercase();
        let stale = {
            let guard = self.league_cache.read().await;
            if let Some(entry) = guard.get(&code) {
                if let Some(ts) = entry.fetched_at
                    && ts.elapsed() < CACHE_TTL
                {
                    return entry.data.clone().unwrap_or_default();
                }
                entry.data.clone().unwrap_or_default()
            } else {
                Vec::new()
            }
        };

        let Some(url) = Self::espn_url_for_league(&code) else {
            return stale;
        };
        if let Ok(resp) = self.http.get(url).send().await
            && resp.status().is_success()
            && let Ok(val) = resp.json::<Value>().await
        {
            let parsed = parse_espn_team_scoreboard(&code, &val);
            let mut guard = self.league_cache.write().await;
            guard.insert(
                code,
                CachedFeed {
                    data: Some(parsed.clone()),
                    fetched_at: Some(Instant::now()),
                },
            );
            return parsed;
        }
        stale
    }

    pub async fn get_multi_league_ticker(&self, leagues: &[&str]) -> Vec<LeagueTickerItem> {
        let mut items = Vec::new();
        for &lg in leagues {
            for g in self.get_league_games(lg).await.into_iter().take(6) {
                items.push(LeagueTickerItem {
                    league: g.league.clone(),
                    event_id: g.event_id,
                    label: format!(
                        "{} {} - {} {}",
                        g.away_abbr, g.away_score, g.home_abbr, g.home_score
                    ),
                    status: g.status,
                    is_live: g.is_live,
                });
            }
        }
        items
    }
}

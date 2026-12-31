//! Pure ESPN public JSON parsers for PGA golf leaderboards and team-sport scoreboards.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct GolfPlayerRow {
    pub position: String,
    pub player: String,
    pub score: String,
    pub thru: String,
    pub today: String,
    pub featured: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct GolfLeaderboardView {
    pub event_id: String,
    pub tournament: String,
    pub status: String,
    pub round: Option<String>,
    pub cut_line: Option<String>,
    pub players: Vec<GolfPlayerRow>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SportsGameView {
    pub event_id: String,
    pub league: String,
    pub sport: String,
    pub status: String,
    pub clock: Option<String>,
    pub period: Option<String>,
    pub away_team: String,
    pub away_abbr: String,
    pub away_score: String,
    pub home_team: String,
    pub home_abbr: String,
    pub home_score: String,
    pub home_win_prob: Option<f64>,
    pub summary: Option<String>,
    pub broadcast: Option<String>,
    pub is_live: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LeagueTickerItem {
    pub league: String,
    pub event_id: String,
    pub label: String,
    pub status: String,
    pub is_live: bool,
}

#[must_use]
pub fn parse_espn_golf_leaderboard(root: &Value) -> Option<GolfLeaderboardView> {
    let event = root.get("events")?.as_array()?.first()?;
    let event_id = event
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("pga-live")
        .to_string();
    let tournament = event
        .get("name")
        .or_else(|| event.get("shortName"))
        .and_then(Value::as_str)
        .unwrap_or("PGA Tour Event")
        .to_string();
    let comp = event.get("competitions")?.as_array()?.first()?;
    let status_type = comp.get("status").and_then(|s| s.get("type"));
    let status = status_type
        .and_then(|t| t.get("shortDetail").or_else(|| t.get("detail")))
        .and_then(Value::as_str)
        .unwrap_or("In Progress")
        .to_string();
    let round = comp
        .get("status")
        .and_then(|s| s.get("period"))
        .and_then(Value::as_i64)
        .map(|p| format!("Round {p}"));

    let competitors = comp.get("competitors")?.as_array()?;
    let mut players = Vec::new();
    for (idx, c) in competitors.iter().take(15).enumerate() {
        let player = c
            .get("athlete")
            .and_then(|a| a.get("displayName").or_else(|| a.get("fullName")))
            .and_then(Value::as_str)
            .unwrap_or("Player")
            .to_string();
        let position = c
            .get("status")
            .and_then(|s| s.get("position"))
            .and_then(|p| p.get("displayName"))
            .and_then(Value::as_str)
            .or_else(|| c.get("sortOrder").and_then(Value::as_str))
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{}", idx + 1));
        let score = c
            .get("score")
            .and_then(|s| {
                s.as_str().map(ToOwned::to_owned).or_else(|| {
                    s.get("displayValue")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned)
                })
            })
            .unwrap_or_else(|| "E".into());
        let thru = c
            .get("status")
            .and_then(|s| s.get("thru"))
            .and_then(|v| {
                v.as_str()
                    .map(ToOwned::to_owned)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .unwrap_or_else(|| "F".into());
        let today = c
            .get("linescores")
            .and_then(Value::as_array)
            .and_then(|arr| arr.last())
            .and_then(|ls| {
                ls.get("displayValue")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
                    .or_else(|| {
                        ls.get("value")
                            .and_then(Value::as_f64)
                            .map(|v| format!("{v:.0}"))
                    })
            })
            .unwrap_or_else(|| "E".into());
        players.push(GolfPlayerRow {
            position,
            player,
            score,
            thru,
            today,
            featured: idx < 3,
        });
    }

    let cut_line = comp
        .get("notes")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|n| n.get("headline"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);

    Some(GolfLeaderboardView {
        event_id,
        tournament,
        status,
        round,
        cut_line,
        players,
        updated_at: Utc::now(),
    })
}

#[must_use]
pub fn parse_espn_team_scoreboard(league: &str, root: &Value) -> Vec<SportsGameView> {
    let Some(events) = root.get("events").and_then(Value::as_array) else {
        return Vec::new();
    };
    let sport = match league {
        "NFL" | "CFB" => "football",
        "NBA" => "basketball",
        "MLB" => "baseball",
        "NHL" => "hockey",
        _ => "sports",
    };

    let mut out = Vec::new();
    for ev in events {
        let Some(comp) = ev
            .get("competitions")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
        else {
            continue;
        };
        let Some(competitors) = comp.get("competitors").and_then(Value::as_array) else {
            continue;
        };
        let home = competitors
            .iter()
            .find(|c| c.get("homeAway").and_then(Value::as_str) == Some("home"))
            .or_else(|| competitors.first());
        let away = competitors
            .iter()
            .find(|c| c.get("homeAway").and_then(Value::as_str) == Some("away"))
            .or_else(|| competitors.get(1));
        let (Some(home), Some(away)) = (home, away) else {
            continue;
        };

        let status_obj = comp.get("status");
        let status_type = status_obj.and_then(|s| s.get("type"));
        let state_str = status_type
            .and_then(|t| t.get("state"))
            .and_then(Value::as_str)
            .unwrap_or("pre");
        let status = status_type
            .and_then(|t| t.get("shortDetail").or_else(|| t.get("detail")))
            .and_then(Value::as_str)
            .unwrap_or("Scheduled")
            .to_string();
        let clock = status_obj
            .and_then(|s| s.get("displayClock"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let period = status_obj
            .and_then(|s| s.get("period"))
            .and_then(Value::as_i64)
            .map(|p| format!("P{p}"));

        let home_win_prob = comp
            .get("situation")
            .and_then(|s| s.get("lastPlay"))
            .and_then(|p| p.get("probability"))
            .and_then(|pr| pr.get("homeWinPercentage"))
            .and_then(Value::as_f64);
        let summary = comp
            .get("situation")
            .and_then(|s| s.get("lastPlay"))
            .and_then(|p| p.get("text"))
            .and_then(Value::as_str)
            .or_else(|| {
                comp.get("headlines")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(|h| h.get("shortLinkText"))
                    .and_then(Value::as_str)
            })
            .map(ToOwned::to_owned);
        let broadcast = comp
            .get("broadcasts")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(|b| b.get("names"))
            .and_then(Value::as_array)
            .and_then(|n| n.first())
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);

        out.push(SportsGameView {
            event_id: ev
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            league: league.to_string(),
            sport: sport.to_string(),
            status,
            clock,
            period,
            away_team: away
                .get("team")
                .and_then(|t| t.get("shortDisplayName").or_else(|| t.get("displayName")))
                .and_then(Value::as_str)
                .unwrap_or("Away")
                .to_string(),
            away_abbr: away
                .get("team")
                .and_then(|t| t.get("abbreviation"))
                .and_then(Value::as_str)
                .unwrap_or("AWY")
                .to_string(),
            away_score: away
                .get("score")
                .and_then(Value::as_str)
                .unwrap_or("0")
                .to_string(),
            home_team: home
                .get("team")
                .and_then(|t| t.get("shortDisplayName").or_else(|| t.get("displayName")))
                .and_then(Value::as_str)
                .unwrap_or("Home")
                .to_string(),
            home_abbr: home
                .get("team")
                .and_then(|t| t.get("abbreviation"))
                .and_then(Value::as_str)
                .unwrap_or("HME")
                .to_string(),
            home_score: home
                .get("score")
                .and_then(Value::as_str)
                .unwrap_or("0")
                .to_string(),
            home_win_prob,
            summary,
            broadcast,
            is_live: state_str == "in",
        });
    }
    out
}

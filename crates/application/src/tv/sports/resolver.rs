//! Intelligent Program -> ShowProfile entity resolver matching local speech transcripts
//! against currently live ESPN events and priority-ordered user profiles.

use chrono::Utc;
use tv_protocol::{DetectedProgram, ShowProfileConfig, TranscriptEntities};

use super::parser::{GolfLeaderboardView, SportsGameView};

#[must_use]
pub fn resolve_program_and_profile(
    transcript: &str,
    entities: &TranscriptEntities,
    golf: Option<&GolfLeaderboardView>,
    games: &[SportsGameView],
    profiles: &[ShowProfileConfig],
) -> (Option<DetectedProgram>, Option<ShowProfileConfig>) {
    let lower_transcript = transcript.to_ascii_lowercase();
    let mut detected: Option<DetectedProgram> = None;

    if !entities.teams.is_empty() {
        let matched_game = games.iter().find(|g| {
            entities.teams.iter().any(|t| {
                let tl = t.to_ascii_lowercase();
                g.home_team.to_ascii_lowercase().contains(&tl)
                    || g.away_team.to_ascii_lowercase().contains(&tl)
                    || g.home_abbr.eq_ignore_ascii_case(t)
                    || g.away_abbr.eq_ignore_ascii_case(t)
            })
        });
        if let Some(g) = matched_game {
            detected = Some(DetectedProgram {
                title: format!("{} vs {}", g.away_team, g.home_team),
                sport: Some(g.sport.clone()),
                league: Some(g.league.clone()),
                teams: vec![g.away_team.clone(), g.home_team.clone()],
                event_id: Some(g.event_id.clone()),
                network: g
                    .broadcast
                    .clone()
                    .or_else(|| entities.networks.first().cloned()),
                confidence: 0.94,
                raw_transcript_snippet: Some(truncate_snippet(transcript)),
                identified_at: Utc::now(),
            });
        }
    }

    if detected.is_none()
        && (entities
            .leagues
            .iter()
            .any(|l| l.eq_ignore_ascii_case("PGA"))
            || entities
                .sports
                .iter()
                .any(|s| s.eq_ignore_ascii_case("golf")))
    {
        let title = golf
            .map(|g| g.tournament.clone())
            .or_else(|| entities.shows.first().cloned())
            .unwrap_or_else(|| "PGA Tour".into());
        detected = Some(DetectedProgram {
            title,
            sport: Some("golf".into()),
            league: Some("PGA".into()),
            teams: Vec::new(),
            event_id: golf.map(|g| g.event_id.clone()),
            network: entities.networks.first().cloned(),
            confidence: 0.90,
            raw_transcript_snippet: Some(truncate_snippet(transcript)),
            identified_at: Utc::now(),
        });
    }

    if detected.is_none()
        && (!entities.leagues.is_empty()
            || !entities.shows.is_empty()
            || !entities.teams.is_empty())
    {
        let league = entities.leagues.first().cloned();
        let sport = entities.sports.first().cloned();
        let title = entities
            .shows
            .first()
            .cloned()
            .or_else(|| {
                if entities.teams.len() >= 2 {
                    Some(format!("{} vs {}", entities.teams[0], entities.teams[1]))
                } else {
                    entities.teams.first().cloned()
                }
            })
            .or_else(|| league.clone())
            .unwrap_or_else(|| "Live Broadcast".into());
        detected = Some(DetectedProgram {
            title,
            sport,
            league,
            teams: entities.teams.clone(),
            event_id: None,
            network: entities.networks.first().cloned(),
            confidence: 0.78,
            raw_transcript_snippet: Some(truncate_snippet(transcript)),
            identified_at: Utc::now(),
        });
    }

    let mut sorted: Vec<&ShowProfileConfig> = profiles.iter().filter(|p| p.enabled).collect();
    sorted.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| a.name.cmp(&b.name))
    });

    let mut matched_profile: Option<ShowProfileConfig> = None;
    let mut fallback_profile: Option<ShowProfileConfig> = None;

    for prof in sorted {
        if prof.match_rules.default_fallback && fallback_profile.is_none() {
            fallback_profile = Some(prof.clone());
        }
        if profile_matches(prof, detected.as_ref(), &lower_transcript) {
            matched_profile = Some(prof.clone());
            break;
        }
    }

    (detected, matched_profile.or(fallback_profile))
}

fn profile_matches(
    prof: &ShowProfileConfig,
    program: Option<&DetectedProgram>,
    lower_transcript: &str,
) -> bool {
    let rules = &prof.match_rules;
    let has_explicit_rule = !rules.sports.is_empty()
        || !rules.leagues.is_empty()
        || !rules.teams.is_empty()
        || !rules.keywords.is_empty()
        || !rules.networks.is_empty();
    if !has_explicit_rule {
        return false;
    }

    if let Some(prog) = program {
        if let Some(ref lg) = prog.league
            && rules.leagues.iter().any(|r| r.eq_ignore_ascii_case(lg))
        {
            return true;
        }
        if let Some(ref sp) = prog.sport
            && rules.sports.iter().any(|r| r.eq_ignore_ascii_case(sp))
        {
            return true;
        }
        if rules.teams.iter().any(|rt| {
            prog.teams
                .iter()
                .any(|pt| pt.to_ascii_lowercase().contains(&rt.to_ascii_lowercase()))
        }) {
            return true;
        }
        if let Some(ref net) = prog.network
            && rules.networks.iter().any(|r| r.eq_ignore_ascii_case(net))
        {
            return true;
        }
    }

    rules
        .keywords
        .iter()
        .any(|kw| !kw.trim().is_empty() && lower_transcript.contains(&kw.to_ascii_lowercase()))
}

fn truncate_snippet(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= 140 {
        trimmed.to_string()
    } else {
        let s: String = trimmed.chars().take(137).collect();
        format!("{s}...")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tv::sports::parser::{parse_espn_golf_leaderboard, parse_espn_team_scoreboard};
    use serde_json::json;
    use tv_protocol::{ActionMode, IntermissionLayout, ProfileMatchRules};

    #[test]
    fn parses_espn_fixtures_and_resolves_profiles() {
        let golf_fixture = json!({
            "events": [{
                "id": "401580340",
                "name": "The Masters Tournament",
                "competitions": [{
                    "status": { "period": 4, "type": { "shortDetail": "Final Round" } },
                    "notes": [{ "headline": "Projected Cut: +2" }],
                    "competitors": [
                        {
                            "athlete": { "displayName": "Scottie Scheffler" },
                            "score": "-11",
                            "status": { "position": { "displayName": "1" }, "thru": 14 },
                            "linescores": [{ "displayValue": "-3" }]
                        },
                        {
                            "athlete": { "displayName": "Rory McIlroy" },
                            "score": "-9",
                            "status": { "position": { "displayName": "T2" }, "thru": 15 },
                            "linescores": [{ "displayValue": "-2" }]
                        }
                    ]
                }]
            }]
        });

        let golf = parse_espn_golf_leaderboard(&golf_fixture);
        assert!(golf.is_some());
        if let Some(ref lb) = golf {
            assert_eq!(lb.tournament, "The Masters Tournament");
            assert_eq!(lb.players.len(), 2);
            assert_eq!(lb.cut_line.as_deref(), Some("Projected Cut: +2"));
        }

        let nfl_fixture = json!({
            "events": [{
                "id": "401671889",
                "competitions": [{
                    "status": { "period": 3, "displayClock": "04:12", "type": { "state": "in", "shortDetail": "4:12 - 3rd" } },
                    "broadcasts": [{ "names": ["FOX"] }],
                    "situation": {
                        "lastPlay": {
                            "text": "J. Hurts pass complete for 18 yds.",
                            "probability": { "homeWinPercentage": 0.64 }
                        }
                    },
                    "competitors": [
                        { "homeAway": "home", "score": "24", "team": { "shortDisplayName": "Eagles", "abbreviation": "PHI" } },
                        { "homeAway": "away", "score": "17", "team": { "shortDisplayName": "Chiefs", "abbreviation": "KC" } }
                    ]
                }]
            }]
        });
        let games = parse_espn_team_scoreboard("NFL", &nfl_fixture);
        assert_eq!(games.len(), 1);
        assert!(games[0].is_live);

        let profiles = vec![
            ShowProfileConfig {
                id: "golf".into(),
                name: "PGA Tour Leaderboard".into(),
                priority: 90,
                match_rules: ProfileMatchRules {
                    leagues: vec!["PGA".into()],
                    sports: vec!["golf".into()],
                    ..Default::default()
                },
                action_mode: ActionMode::SmartSwap,
                intermission_layout: IntermissionLayout::GolfLeaderboard,
                lighting_scene_on_ad: Some("Warm Intermission".into()),
                auto_skip_max_jumps: 0,
                enabled: true,
            },
            ShowProfileConfig {
                id: "nfl".into(),
                name: "NFL Gamecast".into(),
                priority: 85,
                match_rules: ProfileMatchRules {
                    leagues: vec!["NFL".into()],
                    ..Default::default()
                },
                action_mode: ActionMode::SmartSwap,
                intermission_layout: IntermissionLayout::SportsGamecast,
                lighting_scene_on_ad: None,
                auto_skip_max_jumps: 0,
                enabled: true,
            },
            ShowProfileConfig {
                id: "calm".into(),
                name: "Calm Ambient House".into(),
                priority: 10,
                match_rules: ProfileMatchRules {
                    default_fallback: true,
                    ..Default::default()
                },
                action_mode: ActionMode::CalmIntermission,
                intermission_layout: IntermissionLayout::CalmAmbientHouse,
                lighting_scene_on_ad: None,
                auto_skip_max_jumps: 0,
                enabled: true,
            },
        ];

        let entities = TranscriptEntities {
            sports: vec!["football".into()],
            leagues: vec!["NFL".into()],
            teams: vec!["Eagles".into()],
            shows: Vec::new(),
            networks: vec!["FOX".into()],
        };
        let (prog, prof) = resolve_program_and_profile(
            "Eagles drive in the third quarter on FOX",
            &entities,
            golf.as_ref(),
            &games,
            &profiles,
        );
        assert_eq!(
            prog.as_ref().and_then(|p| p.event_id.as_deref()),
            Some("401671889")
        );
        assert_eq!(prof.as_ref().map(|p| p.id.as_str()), Some("nfl"));
    }
}

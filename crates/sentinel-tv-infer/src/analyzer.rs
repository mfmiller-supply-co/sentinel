//! Commercial verbal cue & sports/show/network entity analyzer over local transcripts.

use tv_protocol::TranscriptEntities;

const COMMERCIAL_CUES: &[(&str, f64)] = &[
    ("we'll be right back", 0.55),
    ("we will be right back", 0.55),
    ("right back after", 0.55),
    ("after these messages", 0.60),
    ("after this brief break", 0.55),
    ("side effects may include", 0.85),
    ("ask your doctor", 0.80),
    ("do not take if you are allergic", 0.85),
    ("call 1-800", 0.75),
    ("call 1 800", 0.75),
    ("call now", 0.50),
    ("limited time offer", 0.65),
    ("terms and conditions apply", 0.70),
    ("switch and save", 0.70),
    ("bundle home and auto", 0.75),
    ("zero percent apr", 0.75),
    ("for well qualified buyers", 0.75),
    ("act now", 0.55),
    ("visit us online", 0.45),
    ("sponsored by", 0.40),
    ("brought to you by", 0.35),
];

const GOLF_KEYWORDS: &[&str] = &[
    "pga tour",
    "pga championship",
    "the masters",
    "augusta national",
    "us open golf",
    "fedexcup",
    "fedex cup",
    "ryder cup",
    "the players",
    "leaderboard",
    "tee box",
    "fairway",
    "birdie",
    "par four",
    "par five",
    "par three",
    "green jacket",
];

const LEAGUE_KEYWORDS: &[(&str, &str, &str)] = &[
    ("pga", "PGA", "golf"),
    ("masters", "PGA", "golf"),
    ("fedexcup", "PGA", "golf"),
    ("nfl", "NFL", "football"),
    ("touchdown", "NFL", "football"),
    ("quarterback", "NFL", "football"),
    ("red zone", "NFL", "football"),
    ("college football", "CFB", "football"),
    ("ncaa football", "CFB", "football"),
    ("sec football", "CFB", "football"),
    ("big ten", "CFB", "football"),
    ("nba", "NBA", "basketball"),
    ("three pointer", "NBA", "basketball"),
    ("free throw", "NBA", "basketball"),
    ("mlb", "MLB", "baseball"),
    ("home run", "MLB", "baseball"),
    ("strikeout", "MLB", "baseball"),
    ("bottom of the", "MLB", "baseball"),
    ("nhl", "NHL", "hockey"),
    ("power play", "NHL", "hockey"),
    ("hat trick", "NHL", "hockey"),
];

const KNOWN_TEAMS: &[(&str, &str, &str)] = &[
    ("eagles", "Eagles", "NFL"),
    ("chiefs", "Chiefs", "NFL"),
    ("bills", "Bills", "NFL"),
    ("ravens", "Ravens", "NFL"),
    ("49ers", "49ers", "NFL"),
    ("cowboys", "Cowboys", "NFL"),
    ("steelers", "Steelers", "NFL"),
    ("lions", "Lions", "NFL"),
    ("packers", "Packers", "NFL"),
    ("bengals", "Bengals", "NFL"),
    ("penn state", "Penn State", "CFB"),
    ("ohio state", "Ohio State", "CFB"),
    ("michigan", "Michigan", "CFB"),
    ("alabama", "Alabama", "CFB"),
    ("georgia", "Georgia", "CFB"),
    ("notre dame", "Notre Dame", "CFB"),
    ("celtics", "Celtics", "NBA"),
    ("lakers", "Lakers", "NBA"),
    ("nuggets", "Nuggets", "NBA"),
    ("sixers", "76ers", "NBA"),
    ("76ers", "76ers", "NBA"),
    ("knicks", "Knicks", "NBA"),
    ("warriors", "Warriors", "NBA"),
    ("phillies", "Phillies", "MLB"),
    ("yankees", "Yankees", "MLB"),
    ("dodgers", "Dodgers", "MLB"),
    ("braves", "Braves", "MLB"),
    ("astros", "Astros", "MLB"),
    ("flyers", "Flyers", "NHL"),
    ("penguins", "Penguins", "NHL"),
    ("rangers", "Rangers", "NHL"),
    ("bruins", "Bruins", "NHL"),
    ("oilers", "Oilers", "NHL"),
];

const NETWORKS: &[(&str, &str)] = &[
    ("golf channel", "Golf Channel"),
    ("espn", "ESPN"),
    ("cbs sports", "CBS"),
    ("cbs", "CBS"),
    ("nbc sports", "NBC"),
    ("nbc", "NBC"),
    ("fox sports", "FOX"),
    ("fs1", "FS1"),
    ("abc", "ABC"),
    ("tnt", "TNT"),
    ("tbs", "TBS"),
    ("nfl network", "NFL Network"),
];

#[derive(Debug, Clone)]
pub struct TranscriptAnalysis {
    pub commercial_cues: Vec<String>,
    pub commercial_cue_score: f64,
    pub entities: TranscriptEntities,
}

fn push_unique(list: &mut Vec<String>, value: &str) {
    if !list
        .iter()
        .any(|existing| existing.eq_ignore_ascii_case(value))
    {
        list.push(value.to_string());
    }
}

#[must_use]
pub fn analyze_transcript(transcript: &str) -> TranscriptAnalysis {
    let lower = transcript.to_ascii_lowercase();
    let mut commercial_cues = Vec::new();
    let mut cue_score = 0.0_f64;

    for &(phrase, weight) in COMMERCIAL_CUES {
        if lower.contains(phrase) {
            commercial_cues.push(phrase.to_string());
            cue_score = (cue_score + weight).min(1.0);
        }
    }

    let mut entities = TranscriptEntities::default();

    for &kw in GOLF_KEYWORDS {
        if lower.contains(kw) {
            push_unique(&mut entities.sports, "golf");
            push_unique(&mut entities.leagues, "PGA");
            if kw.contains("masters") {
                push_unique(&mut entities.shows, "The Masters");
            } else if kw.contains("pga championship") {
                push_unique(&mut entities.shows, "PGA Championship");
            } else if kw.contains("players") {
                push_unique(&mut entities.shows, "THE PLAYERS Championship");
            } else if kw.contains("pga tour") {
                push_unique(&mut entities.shows, "PGA Tour");
            }
        }
    }

    for &(kw, league, sport) in LEAGUE_KEYWORDS {
        if lower.contains(kw) {
            push_unique(&mut entities.leagues, league);
            push_unique(&mut entities.sports, sport);
        }
    }

    for &(needle, canonical, league) in KNOWN_TEAMS {
        if lower.contains(needle) {
            push_unique(&mut entities.teams, canonical);
            push_unique(&mut entities.leagues, league);
            let sport = match league {
                "NFL" | "CFB" => "football",
                "NBA" => "basketball",
                "MLB" => "baseball",
                "NHL" => "hockey",
                _ => "sports",
            };
            push_unique(&mut entities.sports, sport);
        }
    }

    for &(needle, canonical) in NETWORKS {
        if lower.contains(needle) {
            push_unique(&mut entities.networks, canonical);
        }
    }

    TranscriptAnalysis {
        commercial_cues,
        commercial_cue_score: cue_score,
        entities,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_commercial_cues_and_sports_entities() {
        let ad = analyze_transcript(
            "Ask your doctor today. Side effects may include drowsiness. Call 1-800 now!",
        );
        assert!(ad.commercial_cue_score >= 0.9);
        assert!(ad.commercial_cues.len() >= 3);

        let golf = analyze_transcript(
            "Welcome back to CBS coverage of the PGA Tour leaderboard, birdie putt on the par four.",
        );
        assert!(golf.entities.leagues.contains(&"PGA".to_string()));
        assert!(golf.entities.sports.contains(&"golf".to_string()));
        assert!(golf.entities.networks.contains(&"CBS".to_string()));

        let nfl =
            analyze_transcript("Eagles versus Chiefs on FOX, touchdown pass in the red zone!");
        assert!(nfl.entities.leagues.contains(&"NFL".to_string()));
        assert!(nfl.entities.teams.contains(&"Eagles".to_string()));
        assert!(nfl.entities.teams.contains(&"Chiefs".to_string()));
    }
}

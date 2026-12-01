use std::path::{Path, PathBuf};

use anyhow::Context;
use serde_json::{Value, json};

pub const SENTINEL_SKILL_MD: &str = include_str!("../../../skills/sentinel/SKILL.md");

#[derive(Debug, Clone, Copy, clap::ValueEnum)]
pub enum SkillTarget {
    /// Install into ~/.agents/skills/sentinel and any detected agent directories (Claude, Cursor).
    Auto,
    /// Install into all standard agent skill directories (~/.agents, ~/.claude, ~/.cursor).
    All,
    /// Standard cross-agent skills directory (~/.agents/skills/sentinel — Antigravity, Codex, OpenCode).
    Agents,
    /// Claude Code skills directory (~/.claude/skills/sentinel).
    Claude,
    /// Cursor skills directory (~/.cursor/skills/sentinel).
    Cursor,
}

fn home_dir() -> anyhow::Result<PathBuf> {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .context("could not determine HOME directory")
}

pub fn install_skill(target: SkillTarget, custom_dir: Option<&Path>) -> anyhow::Result<Value> {
    let mut destinations: Vec<PathBuf> = Vec::new();

    if let Some(dir) = custom_dir {
        destinations.push(dir.join("sentinel").join("SKILL.md"));
    } else {
        let home = home_dir()?;
        let agents_dir = home.join(".agents");
        let claude_dir = home.join(".claude");
        let cursor_dir = home.join(".cursor");

        match target {
            SkillTarget::Agents => {
                destinations.push(agents_dir.join("skills").join("sentinel").join("SKILL.md"));
            }
            SkillTarget::Claude => {
                destinations.push(claude_dir.join("skills").join("sentinel").join("SKILL.md"));
            }
            SkillTarget::Cursor => {
                destinations.push(cursor_dir.join("skills").join("sentinel").join("SKILL.md"));
            }
            SkillTarget::All => {
                destinations.push(agents_dir.join("skills").join("sentinel").join("SKILL.md"));
                destinations.push(claude_dir.join("skills").join("sentinel").join("SKILL.md"));
                destinations.push(cursor_dir.join("skills").join("sentinel").join("SKILL.md"));
            }
            SkillTarget::Auto => {
                // Always install into the universal ~/.agents/skills/sentinel location
                destinations.push(agents_dir.join("skills").join("sentinel").join("SKILL.md"));
                // Also install into Claude Code / Cursor if those agent config dirs exist
                if claude_dir.exists() {
                    destinations.push(claude_dir.join("skills").join("sentinel").join("SKILL.md"));
                }
                if cursor_dir.exists() {
                    destinations.push(cursor_dir.join("skills").join("sentinel").join("SKILL.md"));
                }
            }
        }
    }

    let mut installed_paths = Vec::new();
    for dest in destinations {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create {}", parent.display()))?;
        }
        std::fs::write(&dest, SENTINEL_SKILL_MD)
            .with_context(|| format!("failed to write {}", dest.display()))?;
        installed_paths.push(dest.to_string_lossy().to_string());
    }

    Ok(json!({
        "installed": true,
        "skill": "sentinel",
        "paths": installed_paths,
    }))
}

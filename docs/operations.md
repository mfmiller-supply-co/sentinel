# Operations, Deployment, Backup, and Recovery

## Target Environment

Designed for continuous operation on Linux (`x86_64` and `aarch64`), especially Debian-based **Proxmox LXC** containers, requiring only:
1. The `hcc` binary (with embedded dashboard and bundled SQLite).
2. A single persistent data directory (default `/var/lib/hcc`).
3. Optional: `ffmpeg` on `PATH` if transcoding non-H.264 cameras or two-way audio for HomeKit.

## Installation (Debian / Proxmox LXC)

```bash
sudo useradd --system --home-dir /var/lib/hcc --create-home --shell /usr/sbin/nologin hcc
sudo install -m 0755 hcc /usr/local/bin/hcc
sudo mkdir -p /etc/hcc /var/lib/hcc/backups
sudo cp deploy/config.example.toml /etc/hcc/config.toml
sudo chown -R hcc:hcc /var/lib/hcc /etc/hcc
sudo chmod 0700 /var/lib/hcc
sudo cp deploy/hcc.service /etc/systemd/system/hcc.service
sudo systemctl daemon-reload
sudo systemctl enable --now hcc
```

## Encryption Key Management

`hcc` encrypts integration credentials and HomeKit secrets at rest using ChaCha20-Poly1305.
- Provide a 32-byte hex or base64 master key via `HCC_MASTER_KEY` or `security.master_key_file` (default `/var/lib/hcc/master.key`, `0600` permissions).
- **Back up the master key separately from database backups** so a compromised DB backup alone cannot decrypt credentials.

## Online Backup & Restore

SQLite WAL-safe online backups use `VACUUM INTO` inside a consistent read transaction:

```bash
# Create consistent online backup while hcc is running
hcc backup create --config /etc/hcc/config.toml --output /var/lib/hcc/backups/

# Verify backup integrity
sqlite3 /var/lib/hcc/backups/hcc-backup-*.sqlite "PRAGMA integrity_check;"

# Restore (stop service first)
sudo systemctl stop hcc
hcc backup restore --config /etc/hcc/config.toml --input /var/lib/hcc/backups/hcc-backup-YYYYMMDDTHHMMSSZ.sqlite
sudo systemctl start hcc
```

## Upgrades

1. Take an online backup with `hcc backup create`.
2. Replace `/usr/local/bin/hcc` with the new release binary.
3. Restart `systemd` (`sudo systemctl restart hcc`). Embedded Diesel migrations run automatically and atomically at startup before accepting traffic.

#!/usr/bin/env bash
# One-time setup of a fresh Oracle Cloud Ubuntu 24.04 ARM VM (S4.7). Safe to
# run again. Run as the default `ubuntu` user (it uses sudo):
#
#   curl -fsSL https://raw.githubusercontent.com/ajhawks/DipseaCapital/main/deploy/oracle/bootstrap.sh -o bootstrap.sh
#   bash bootstrap.sh
#
# What it does:
#   - installs updates and turns on automatic security updates
#   - opens ports 80 and 443 in the VM's own firewall (Oracle's Ubuntu images
#     block them even when the cloud security list allows them); keeps 22
#   - hardens SSH: keys only, no root login
#   - adds a 4 GiB swap file
#   - installs Docker Engine + the compose plugin from Docker's apt repository
#   - creates /opt/voe (app checkout, models, backups, state, .env) and clones the repo
#   - installs the nightly backup timer
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/ajhawks/DipseaCapital.git}"
VOE_ROOT="${VOE_ROOT:-/opt/voe}"
DEPLOY_USER="${DEPLOY_USER:-ubuntu}"
SWAP_SIZE_GB="${SWAP_SIZE_GB:-4}"

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$(id -un)" == "$DEPLOY_USER" ]] || die "run this as $DEPLOY_USER (not root, not another user)"
# shellcheck source=/dev/null
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || die "expected Ubuntu, found ${ID:-unknown}"
[[ "$(dpkg --print-architecture)" == "arm64" ]] || echo "NOTE: not arm64; continuing anyway."

export DEBIAN_FRONTEND=noninteractive

log "1/8 system updates"
sudo apt-get update -q
sudo apt-get -y -q -o Dpkg::Options::=--force-confold upgrade
# iptables-persistent would ask whether to save current rules; answer "no",
# we edit the saved rules file ourselves below.
echo 'iptables-persistent iptables-persistent/autosave_v4 boolean false' | sudo debconf-set-selections
echo 'iptables-persistent iptables-persistent/autosave_v6 boolean false' | sudo debconf-set-selections
sudo apt-get install -y -q ca-certificates curl git gnupg unattended-upgrades iptables-persistent

log "2/8 automatic security updates"
sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
CONF
sudo systemctl enable --now unattended-upgrades >/dev/null

log "3/8 host firewall: allow 80/tcp, 443/tcp, 443/udp (22 stays open)"
# Oracle's Ubuntu image ends the INPUT chain with a REJECT rule, saved in
# /etc/iptables/rules.v4. Add ACCEPT rules before it, both live and in the
# saved file (so they survive a reboot). Docker's own rules are not saved.
RULES=/etc/iptables/rules.v4
open_port() {
  local proto="$1" port="$2"
  local rule=(-p "$proto" -m state --state NEW -m "$proto" --dport "$port" -j ACCEPT)
  if ! sudo iptables -C INPUT "${rule[@]}" 2>/dev/null; then
    local pos
    pos="$(sudo iptables -L INPUT --line-numbers -n | awk '$2 == "REJECT" {print $1; exit}')"
    if [[ -n "$pos" ]]; then sudo iptables -I INPUT "$pos" "${rule[@]}"; else sudo iptables -A INPUT "${rule[@]}"; fi
  fi
  if [[ -f "$RULES" ]]; then
    local line="-A INPUT ${rule[*]}"
    if ! sudo grep -qxF -- "$line" "$RULES"; then
      # Before the first INPUT REJECT line, or else before the filter table's COMMIT.
      sudo awk -v add="$line" '
        /^\*/ { table = $0 }
        !done && (/^-A INPUT -j REJECT/ || (table == "*filter" && /^COMMIT/)) { print add; done = 1 }
        { print }' "$RULES" | sudo tee "$RULES.new" >/dev/null
      sudo mv "$RULES.new" "$RULES"
    fi
  fi
}
open_port tcp 22
open_port tcp 80
open_port tcp 443
open_port udp 443
if [[ ! -f "$RULES" ]]; then
  sudo mkdir -p /etc/iptables
  sudo sh -c "iptables-save > $RULES"
fi
sudo systemctl enable netfilter-persistent >/dev/null

log "4/8 SSH: keys only, no root login"
[[ -s "$HOME/.ssh/authorized_keys" ]] || die "no SSH key in ~/.ssh/authorized_keys; refusing to turn off password login"
sudo tee /etc/ssh/sshd_config.d/60-voe-hardening.conf >/dev/null <<'CONF'
# Voice Order Entry (S4.7): key-based SSH only.
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
CONF
sudo sshd -t
# Ubuntu 24.04 starts sshd per connection (ssh.socket); new logins read the new config.
sudo systemctl try-reload-or-restart ssh

log "5/8 swap file (${SWAP_SIZE_GB} GiB)"
if ! sudo swapon --show=NAME --noheadings | grep -qx /swapfile; then
  if [[ ! -f /swapfile ]]; then
    sudo fallocate -l "${SWAP_SIZE_GB}G" /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile >/dev/null
  fi
  sudo swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/60-voe-swap.conf >/dev/null
sudo sysctl -q --system

log "6/8 Docker Engine + compose plugin (Docker's official apt repository)"
if ! command -v docker >/dev/null 2>&1; then
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -q
  sudo apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
if [[ ! -f /etc/docker/daemon.json ]]; then
  sudo tee /etc/docker/daemon.json >/dev/null <<'CONF'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "5" } }
CONF
  sudo systemctl restart docker
fi
sudo systemctl enable --now docker >/dev/null
sudo usermod -aG docker "$DEPLOY_USER"

log "7/8 /opt/voe layout and the code"
sudo install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 755 "$VOE_ROOT" "$VOE_ROOT/models" "$VOE_ROOT/state"
sudo install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 700 "$VOE_ROOT/backups"
if [[ ! -d "$VOE_ROOT/app/.git" ]]; then
  if ! git clone --quiet "$REPO_URL" "$VOE_ROOT/app"; then
    cat >&2 <<MSG
Could not clone $REPO_URL.
If the repository is private, give this VM a read-only deploy key:
  ssh-keygen -t ed25519 -N '' -f ~/.ssh/voe_deploy
  cat ~/.ssh/voe_deploy.pub     # GitHub → repo → Settings → Deploy keys → Add (read-only)
  printf 'Host github.com\n  IdentityFile ~/.ssh/voe_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
then run again with:  REPO_URL=git@github.com:ajhawks/DipseaCapital.git bash bootstrap.sh
MSG
    exit 1
  fi
fi
if [[ ! -f "$VOE_ROOT/.env" ]]; then
  install -m 600 "$VOE_ROOT/app/deploy/oracle/env.example" "$VOE_ROOT/.env"
  echo "Created $VOE_ROOT/.env from the template: fill it in next."
fi
chmod 600 "$VOE_ROOT/.env"

# Shortcut for everyday commands: `voe ps`, `voe logs -f app`, `voe exec app ...`
ALIAS="alias voe='docker compose -p voe --env-file $VOE_ROOT/.env -f $VOE_ROOT/app/deploy/oracle/docker-compose.yml'"
grep -qxF "$ALIAS" "$HOME/.bashrc" || echo "$ALIAS" >> "$HOME/.bashrc"

log "8/8 nightly backup timer"
# The unit runs as whoever runs this script (ubuntu by default; GCE with OS Login
# uses a different name, set via DEPLOY_USER).
sed -e "s/^User=ubuntu$/User=$DEPLOY_USER/" -e "s/^Group=ubuntu$/Group=$(id -gn)/" \
  "$VOE_ROOT/app/deploy/oracle/systemd/voe-backup.service" \
  | sudo install -m 644 /dev/stdin /etc/systemd/system/voe-backup.service
sudo install -m 644 "$VOE_ROOT/app/deploy/oracle/systemd/voe-backup.timer" /etc/systemd/system/voe-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now voe-backup.timer >/dev/null

cat <<MSG

Bootstrap done. Next (docs/deploy-oracle.md):
  1. Log out and back in (so the docker group applies):  exit
  2. Fill in the settings:   nano $VOE_ROOT/.env
  3. Download the models:    $VOE_ROOT/app/deploy/oracle/fetch-model.sh
  4. Deploy:                 $VOE_ROOT/app/deploy/oracle/deploy.sh
MSG

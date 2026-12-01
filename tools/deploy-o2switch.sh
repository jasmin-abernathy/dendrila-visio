#!/usr/bin/env bash
# Pull-and-publish only Dendrila Visio public files, preserving private runtime.
set -euo pipefail
umask 077
root="$HOME/public_html/visio.advarp.org"
clone="$HOME/repositories/dendrila-visio"
runtime="$HOME/private/dendrila-visio"
[[ -d "$root" && ! -L "$root" && "$(basename "$root")" == visio.advarp.org ]]
[[ -d "$clone/.git" && -f "$runtime/config.php" ]]
[[ "$(git -C "$clone" remote get-url origin)" == "ssh://git@ssh.github.com:443/jasmin-abernathy/dendrila-visio.git" ]]
mkdir -p "$runtime/backups"
exec 9>"$runtime/deploy.lock"
flock -n 9 || exit 0
export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o HostKeyAlias=github.com -i $HOME/.ssh/dendrila_visio_deploy -p 443"
git -C "$clone" fetch origin main
git -C "$clone" checkout main
git -C "$clone" merge --ff-only origin/main
sha=$(git -C "$clone" rev-parse HEAD)
php -l "$clone/public/api.php" >/dev/null
if command -v node >/dev/null 2>&1; then node --check "$clone/public/app.js"; fi
backup="$runtime/backups/$(date -u +%Y%m%dT%H%M%SZ)-$sha"
mkdir -p "$backup"
# No delete. Do not copy the repository root or any private/config file.
for f in index.html style.css app.js api.php robots.txt .htaccess; do
  [[ -f "$clone/public/$f" && ! -L "$clone/public/$f" ]]
  if [[ -f "$root/$f" ]]; then cp -p "$root/$f" "$backup/$f"; fi
done
# Prepare a local htaccess variant. Path only, no credential.
cp "$clone/public/.htaccess" "$runtime/htaccess.next"
printf '\n<IfModule mod_env.c>\nSetEnv DENDRILA_VISIO_CONFIG "%s/config.php"\n</IfModule>\n' "$runtime" >> "$runtime/htaccess.next"
for f in style.css app.js api.php robots.txt index.html; do
  install -m 0644 "$clone/public/$f" "$root/.$f.next"
  mv -f "$root/.$f.next" "$root/$f"
done
install -m 0644 "$runtime/htaccess.next" "$root/.htaccess.next"
mv -f "$root/.htaccess.next" "$root/.htaccess"
# Compare exact served assets; a maintenance or cached page must not pass.
origin=https://visio.advarp.org
for f in index.html app.js style.css; do
  curl -fsS --max-time 20 "$origin/$f?deploy=$sha" -o "$runtime/probe.next"
  cmp -s "$runtime/probe.next" "$clone/public/$f"
done
curl -fsS --max-time 20 "$origin/?deploy=$sha" -o "$runtime/probe.next"
cmp -s "$runtime/probe.next" "$clone/public/index.html"
printf '%s\n' "$sha" > "$runtime/deployed-sha"
echo "Dendrila Visio verified assets at $sha"

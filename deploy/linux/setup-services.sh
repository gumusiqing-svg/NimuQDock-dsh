#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
node_bin="$(command -v node)"
if [[ "$(id -u)" -eq 0 ]]; then
  unit_dir="/etc/systemd/system"
  wanted_by="multi-user.target"
  systemctl_cmd=(systemctl)
else
  unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  wanted_by="default.target"
  systemctl_cmd=(systemctl --user)
fi
dsh_home="$root/.dsh"
dsh_bin="$root/dsh-app/node_modules/@deepseek-ai/dsh/lib/bin.js"

if [[ "$root" == *' '* ]]; then
  echo '项目路径不能包含空格（systemd 服务路径）。' >&2
  exit 1
fi
if [[ ! -f "$root/config.json" || ! -f "$dsh_bin" ]]; then
  echo '请先准备 config.json，并运行 npm ci 和 node install.mjs。' >&2
  exit 1
fi

mkdir -p "$dsh_home/workdir" "$unit_dir"
chmod 700 "$dsh_home"
DSH_HOME="$dsh_home" "$node_bin" "$root/scripts/setup-dsh.mjs"

cat > "$unit_dir/nimuqdock-dsh-web.service" <<EOF
[Unit]
Description=DeepSeek Harness Web for NimuQDock
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$dsh_home/workdir
Environment=DSH_HOME=$dsh_home
ExecStart=$node_bin $dsh_bin web --port 3080 --host 127.0.0.1 --no-open
Restart=on-failure
RestartSec=5

[Install]
WantedBy=$wanted_by
EOF

cat > "$unit_dir/nimuqdock-bridge.service" <<EOF
[Unit]
Description=NimuQDock QQ Bridge
After=network-online.target nimuqdock-dsh-web.service
Wants=network-online.target nimuqdock-dsh-web.service

[Service]
Type=simple
WorkingDirectory=$root
Environment=DSH_HOME=$dsh_home
ExecStart=$node_bin $root/src/main.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=$wanted_by
EOF

"${systemctl_cmd[@]}" daemon-reload
echo '已写入 systemd 服务。配置 SnowLuma 与 DSH 凭据后执行：'
echo "  ${systemctl_cmd[*]} enable --now nimuqdock-dsh-web.service nimuqdock-bridge.service"

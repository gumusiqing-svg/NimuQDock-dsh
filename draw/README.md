# 组队画板（网页版你画我猜）

一个独立的小服务：群里发 `/game 4 start` → 机器人建房间 → 发链接 → 群友点开进同一个画板，
谁先画谁猜由页面自己分配。不依赖 QQ 好友关系，手机浏览器也能画。

## 组成

| 文件 | 作用 |
| --- | --- |
| `server.js` | 房间 + WebSocket 服务，默认监听 `127.0.0.1:3101` |
| `public/index.html` | 单页画板（canvas、调色板、猜词、倒计时、记分） |
| `nimuqdock-draw.service` | systemd 单元（开机自起、崩溃重拉） |

规则：每轮 90 秒，猜中 +10、画手 +5；揭晓 2.5 秒后自动下一轮，画手按在线顺序轮换；
房间 6 小时无人在线自动回收。

## 部署

```bash
# 1. 放文件
sudo mkdir -p /opt/nimuqdock/draw
sudo cp -r server.js public /opt/nimuqdock/draw/

# 2. 依赖：直接用桥接的 node_modules（服务器上已有 ws）
sudo ln -sfn /opt/nimuqdock/bridge/node_modules /opt/nimuqdock/draw/node_modules
#    没有桥接环境时：cd /opt/nimuqdock/draw && npm i ws

# 3. 起服务
sudo cp nimuqdock-draw.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now nimuqdock-draw
curl -s http://127.0.0.1:3101/healthz
```

nginx 需要一个 `/draw/` 反代（注意带上 WebSocket 升级头）：

```nginx
location /draw/ {
    proxy_pass http://127.0.0.1:3101/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;
}
```

> 反向代理的备份文件别放在 `sites-enabled/` 里，否则会被 include 成重复的 default server，导致 nginx 起不来。

## 桥接侧配置

`config.json` 里可选：

```json
"social": {
  "drawBoard": {
    "apiUrl": "http://127.0.0.1:3101",
    "publicUrl": "https://你的域名/draw/"
  }
}
```

不配就是默认值（`127.0.0.1:3101` + `https://rarehare.org/draw/`，请改成你自己的域名）。

## 协议（自己接前端也能用）

- `POST /api/rooms` body `{groupKey}` → `{code}`
- `GET /api/rooms/:code` → 房间状态
- `WS /ws?room=CODE` 消息：
  - `{t:'join',name}` → 回 `{t:'hello',id,...}`
  - `{t:'start'}`（房主）
  - `{t:'stroke',seg:{x1,y1,x2,y2,c,w}}`（仅画手）
  - `{t:'clear'}`（仅画手）
  - `{t:'guess',text}`
  - 服务端推送 `{t:'state'|'chat'|'stroke'|'clear'|'hello'}`

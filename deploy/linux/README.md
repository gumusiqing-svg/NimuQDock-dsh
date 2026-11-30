# Linux 服务器部署

适用于 Linux x64/arm64。保留 Windows 安装和运行路径；Linux 使用 SnowLuma 官方 Docker 框架、主机上的 DeepSeek Harness Web 与本桥接。不要把 Windows 的 `node_modules`、`node/`、`llama/` 或 EXE 安装包复制到 Linux；从 Git 仓库安装依赖。

## 1. SnowLuma 与 QQ

按 [SnowLuma Docker 框架](https://github.com/SnowLuma/SnowLuma.Docker.Framework)说明安装。它提供 Linux QQ、虚拟桌面、扫码页面、WebUI 和 OneBot v11。建议固定一个已验证的 SnowLuma 版本，并持久化框架文档要求的数据卷。

把容器的 OneBot HTTP `3000`、WebSocket `3001`、WebUI `5099`、noVNC `6081` 只映射到宿主机 `127.0.0.1`。通过 SSH 隧道打开 noVNC 扫码，不要把这些管理端口直接暴露到公网。Docker 框架需要 `SYS_PTRACE` 与放宽 seccomp 才能注入 QQ；在可信的专用服务器上使用。确认 QQ 已登录，SnowLuma 的 OneBot 服务已开启，消息格式为 `array`。

## 2. 安装桥接和 DSH

使用 Node.js 22.13+（推荐 Node.js 24）、npm、Python 3、curl。服务器如需网页截图，另装 Chromium；如需 Edge TTS，安装 `edge-tts` Python 包。如需 Linux X11 桌面截屏，另装 `wmctrl` 和 ImageMagick 的 `import`，并给桥接进程设置可访问的 `DISPLAY`。纯无头主机没有可截取的本地桌面；SnowLuma 容器的虚拟桌面也不会自动出现在宿主机的 `DISPLAY` 中。

```bash
git clone https://github.com/gumusiqing-svg/NimuQDock-dsh.git
cd NimuQDock-dsh
npm ci
node install.mjs
cp config.example.json config.json
chmod 600 config.json
```

修改 `config.json`：填写 `ownerQQ`、`allow.private` / `allow.groups`；`onebot.wsUrl` 和 `onebot.httpUrl` 默认指向宿主机的 `127.0.0.1:3001` / `127.0.0.1:3000`。若 SnowLuma 配了 OneBot 令牌，`onebot.accessToken` 必须一致。不要把真实配置提交到 Git。

`node install.mjs` 只安装便携 DSH，不启动服务。运行一次 `bash deploy/linux/setup-services.sh`，它会安装本项目的 DSH preset/MCP，并生成两个 systemd 服务：root 用户使用系统级服务，普通用户使用用户级服务。先启动 DSH、通过 SSH 隧道打开其 Web UI 配置可用的模型与 API 凭据，再启动桥接。下面以普通用户为例；root 用户去掉 `--user`：

```bash
bash deploy/linux/setup-services.sh
systemctl --user enable --now nimuqdock-dsh-web.service
systemctl --user enable --now nimuqdock-bridge.service
systemctl --user status nimuqdock-dsh-web.service nimuqdock-bridge.service
journalctl --user -u nimuqdock-bridge.service -f
```

如需退出登录后继续运行用户服务，管理员执行 `sudo loginctl enable-linger "$(whoami)"`。也可以在终端用 `bash start.sh` 进行首次交互式配置；正式运行请使用 systemd，避免重复启动桥接。

## 3. 验收与功能边界

1. 运行 `npm run test-onebot`，确认 SnowLuma WebSocket 与 HTTP 动作正常。
2. 从白名单 QQ 号发一条私聊，再在允许的群里测试 @、图片、回复和断线重连。
3. 验证 DSH Web、桥接控制台、记忆、语音和网页截图；控制台默认只监听 `127.0.0.1:3100`，远程通过 SSH 隧道访问。
4. 对 Linux 桌面截图，确认 `DISPLAY` 指向桥接进程可访问的 X11 桌面；无桌面时该工具会明确返回错误，不影响 QQ 收发。

语音（可选）：`apt-get install -y python3-pip && pip install --break-system-packages edge-tts`，然后在 `config.json` 里把 `social.voice.backend` 设为 `edge`（`breeze` 需要自己的 API key）。协议端跑在 Docker 里，桥接会自动把音频转成 `base64://` 再发，不需要额外挂载目录。

云端视觉（可选，推荐）：服务器没有 GPU 时，本地 Ollama 跑不动视觉模型，可改接任意 OpenAI 兼容接口。以智谱免费模型为例，在 `config.json` 里写

```json
"vision": { "enabled": true, "backend": "openai", "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
              "model": "glm-4v-flash", "apiKeyFile": "/opt/nimuqdock/vision-api-key.txt" },
"stickers": { "visionBackend": "openai", "visionBaseUrl": "https://open.bigmodel.cn/api/paas/v4",
                "visionModel": "glm-4v-flash", "visionApiKeyFile": "/opt/nimuqdock/vision-api-key.txt" }
```

key 文件权限 `600`，不进仓库。不配则保持 `ollama` 行为（需要本机 11434 有视觉模型）。

Windows 的现有 `.bat`、PowerShell 截图和语音路径保持不变。Linux 的网页截图使用 Chromium，Edge TTS 使用 `python3 -m edge_tts`，X11 桌面截图使用 `wmctrl` + `import`。本地判断模型可复用已有 OpenAI 兼容服务，或在 `judge.llamaServer` 指定 Linux 的 `llama-server` 路径；Windows 内置的 `llama-server.exe` 不能在 Linux 运行。

## 4. 每日摘要与群友档案（可选，无 GPU 服务器推荐）

桥接每天 23 点会把当天聊天压成「那天的摘要」，并顺手刷新活跃群友的档案。默认走本地 Ollama；
没有 GPU 的机器可以切到任意 OpenAI 兼容接口（智谱 `glm-4-flash` 免费档已实测可用）：

```json
"social": {
  "memory": {
    "summaryHour": 23,
    "summarizeBackend": "openai",
    "summarizeBaseUrl": "https://open.bigmodel.cn/api/paas/v4",
    "summarizeModel": "glm-4-flash",
    "summarizeApiKeyFile": "/opt/nimuqdock/vision-api-key.txt",
    "profileBackend": "openai",
    "profileModel": "glm-4-flash",
    "profileApiKeyFile": "/opt/nimuqdock/vision-api-key.txt"
  }
}
```

- `backend` 不填 = `ollama`，行为与旧版一致。
- 留空 `profileBackend` 时跟随 `summarizeBackend`。
- 摘要只写库（`daily_summaries` 表），不额外占用会话上下文。
- 手动补跑某一天：`node -e "import('./src/memory/daily.js').then(m=>m.summarizeDay({day:'2026-11-27',cfg:require('./src/config.js').loadConfig()}))"`

## 5. QQ 群聊和私聊共用长期记忆

QQ 消息原文默认都写入同一个 `state/memory/memory.db`。要让手动保存的长期记忆也在所有群聊和私聊中共享，先停止桥接，运行 `node scripts/merge-persona-memory.mjs` 合并旧条目，然后在 `config.json` 设置 `social.memory.sharedAcrossConversations` 为 `true`，再启动桥接。旧的逐会话 `memory.json` 保留，合并后的文件是 `state/persona/shared/memory.json`。会话上下文和短期话题仍分别维护，避免不同聊天的当前对话互相串线。

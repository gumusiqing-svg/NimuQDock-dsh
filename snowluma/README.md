# SnowLuma 协议端接入

> NimuQDock 的「协议端」指真正跟 QQ 打交道的那个进程。桥接只认 OneBot11 协议，所以 NapCat 和 SnowLuma 都能接——区别在下面。

## 为什么用 SnowLuma

| | NapCat（传统方案） | SnowLuma |
| --- | --- | --- |
| 接入方式 | 重启 QQ 并注入 DLL/补丁 | 注入运行中的 QQNT 进程 |
| 对 QQ 登录的影响 | 要退出当前 QQ，通常要单独一个号 | 自己的号可以继续用，不用退出 |
| 断线恢复 | 需要重新走登录/扫码 | 重启 QQ 后跑一次 `snowluma-inject.ps1` 即可 |
| 图形界面要求 | 需要 | 需要（QQNT 必须登录且会话不掉） |

## 目录长这样

```
NimuQDock/
├─ app/                      桥接本体（node app\src\main.js）
├─ snowluma/
│  ├─ pkg/                   SnowLuma 本体（自己下载放进来，不入库）
│  └─ start-snowluma.bat     由 start-snowluma.example.bat 复制而来
├─ snowluma-webui.cmd        由 snowluma-webui.cmd.example 复制并填账号密码（不入库）
├─ snowluma-inject.ps1       把 SnowLuma 注入正在运行的 QQ
├─ run-snowluma.vbs          隐藏窗口启动 SnowLuma
├─ start-bridge.bat          隐藏窗口启动桥接
├─ run-bridge.vbs
├─ check-bridge.ps1          看护：桥接活着但协议端掉了就重启桥接
└─ autostart-snowluma.bat    开机自启：SnowLuma → 注入 → 桥接 → 看护
```

## 第一次配置（三步）

1. **放 SnowLuma 本体**
   从 SnowLuma 的发布页下载后，把它的 `pkg` 目录整个放到 `snowluma\pkg`，然后
   `copy snowluma\start-snowluma.example.bat snowluma\start-snowluma.bat`（如果你的 Node 不在 PATH，把里面的 `node.exe` 换成完整路径）。

2. **填 WebUI 账号密码**
   `copy snowluma-webui.cmd.example snowluma-webui.cmd`，把 `SNOW_USER` / `SNOW_PASS` 改成 SnowLuma WebUI 的账号密码。
   这个文件**不要提交到仓库**（`.gitignore` 已排除）。

3. **对齐 OneBot11 配置**
   - SnowLuma：`snowluma\pkg\config\onebot_<你的QQ号>.json`，需要 WebSocket 服务端 `127.0.0.1:3001`、HTTP 服务端 `127.0.0.1:3000`，`messageFormat: "array"`。
   - 桥接：`app\config.json` 里的 `napcat.wsUrl` / `napcat.httpUrl` / `napcat.accessToken` 要和上面那个 json 的 `accessToken` 一致。
   - （字段名叫 `napcat` 是历史原因，接 SnowLuma 时不用改。）

## 日常启动

双击 `autostart-snowluma.bat`，或者挂到计划任务里每 2 分钟跑一次：

```
wscript.exe "C:\路径\NimuQDock\run-hidden.vbs"
```

流程是：3001 没在听 → 起 SnowLuma → 注入 QQ → 等 3001 上线（最多 2 分钟）→ 起桥接 → 跑 `check-bridge.ps1`。
日志写在 `autostart.log`。

## 常见问题

- **`inject failed: ... no webui credentials`**：没建 `snowluma-webui.cmd`，或者里面的用户名密码不对。
- **5099 连不上**：SnowLuma 没起来。去 `snowluma\pkg` 手动跑一次 `start-snowluma.bat` 看看报错。
- **QQ 自动更新/重启后掉线**：正常现象，`autostart-snowluma.bat` 下一轮会把 QQ 重新注入；也可以手动跑 `powershell -File snowluma-inject.ps1`。
- **能连上但发不出消息**：检查 `accessToken` 两边是否一致、SnowLuma 里是否允许多个 WS 连接。

## 合规提醒

SnowLuma / NapCat 都是第三方 QQ 协议实现，使用方式处在腾讯用户协议的灰色地带，存在账号风险。请用你自己的小号测试，并自行评估。

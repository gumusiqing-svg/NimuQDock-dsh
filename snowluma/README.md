# SnowLuma 接入

NimuQDock 只通过 SnowLuma 的 OneBot v11 接口连接 QQ。安装器不会下载 SnowLuma；请先自行安装并登录 QQ。

## 配置

1. 按 SnowLuma 的安装说明准备程序，并把它的 `pkg` 目录放到本项目的 `snowluma/pkg`。
2. 把项目根目录的 `start-snowluma.example.bat` 复制为 `snowluma/start-snowluma.bat`。如 Node 不在 PATH，修改脚本中的 `node.exe` 路径。
3. 把 `snowluma-webui.cmd.example` 复制为 `snowluma-webui.cmd`，填写 WebUI 账号密码。此文件被 Git 忽略，不要打包或分享。
4. 在 SnowLuma 中为机器人 QQ 开启 OneBot v11 HTTP 服务端和正向 WebSocket 服务端。默认分别监听 `127.0.0.1:3000`、`127.0.0.1:3001`；消息格式设为 `array`。
5. 在 `config.json` 中填写相同的连接地址和令牌：

```json
{
  "protocol": "snowluma",
  "onebot": {
    "wsUrl": "ws://127.0.0.1:3001",
    "httpUrl": "http://127.0.0.1:3000",
    "accessToken": ""
  }
}
```

配置中的令牌必须与 SnowLuma 的 OneBot 令牌一致。旧 `napcat` 字段只供升级时迁移到 `onebot`，新配置不再使用它。

## 启动与检查

先启动 SnowLuma 并登录 QQ，再运行 `start.bat`。启动脚本会等待配置的 WebSocket 端口；若已填写 WebUI 凭据，还会尝试执行 `snowluma-inject.ps1`。

用 `npm run test-onebot` 检查 WebSocket 连接和 HTTP 动作。测试脚本不会主动发消息；要验证真实收发，可分别加 `--send-private` 或 `--send-group` 参数。

`autostart-snowluma.bat` 是可选的 Windows 看护脚本。请先确认 SnowLuma 的启动脚本和端口配置，再设置开机任务。不要把 `snowluma/pkg`、`snowluma-webui.cmd` 或 QQ 登录数据提交到仓库。
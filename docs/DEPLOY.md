# 部署指南

本项目只使用 SnowLuma 提供的 OneBot v11 接口。SnowLuma 需单独安装；NimuQDock 安装器不会下载或启动 NapCat。

## Windows 安装

1. 安装 QQ 客户端，并按 [SnowLuma 接入说明](../snowluma/README.md) 准备 SnowLuma，登录要接入的 QQ 号。
2. 安装 NimuQDock：运行图形安装器，或在源码目录执行 `npm ci`、`install.bat`。安装器可安装 DSH 和可选判断模型。
3. 复制 `config.example.json` 为 `config.json`，填写 `ownerQQ`、白名单及 `onebot.wsUrl`、`onebot.httpUrl`、`onebot.accessToken`。地址与 SnowLuma 配置保持一致；消息格式设为 `array`。
4. 先启动 SnowLuma 并确认 OneBot 服务就绪，再运行 `start.bat`。
5. 执行 `npm run test-onebot` 检查连接。再用自己的测试 QQ 检查私聊、群聊、图片与断线重连。

## 旧配置迁移

`start.bat` 会读取旧 `napcat` 字段中的 OneBot 连接地址和令牌，写入 `onebot`，然后移除旧字段。请先确认这些地址和令牌与 SnowLuma 一致。旧 NapCat 进程与登录数据不会由迁移脚本删除。

## 卸载

卸载程序删除所选项目目录及其便携组件。项目目录外安装的 SnowLuma 和 QQ 客户端不受影响。卸载前备份 `config.json` 和 `state/`，并关闭桥接进程。
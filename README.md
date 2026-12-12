# Character Mind

一款 Windows 纯文字对话应用。我们希望，隔几天再聊，你遇到的还是同一个角色。

比如，原本约好周五在东馆看展，后来你说「改到周六吧」。理想的回应是「好，周六，还是东馆见。」

![Character Mind 离线主界面：角色名称、草稿输入框与模型选择入口](assets/character-mind.svg)

## 怎样接着聊

- **角色由你设定。** 名字和行为准则由你编辑，所有对话共用。
- **约定由你确认。** 每段在线对话最多固定三条约定，重启后仍保留。改动后需重新确认。
- **长任务放在后台。** 可以一边聊天，一边让角色整理两份文字材料，分别暂停或继续。

默认离线，可整理记录、写草稿，不生成回复。在线对话需本人在设置中填写 DeepSeek 密钥并确认，使用时可能计费。[数据与隐私](SECURITY.md)

## 从源码运行

Windows x64 · Node.js 24 · npm 11 · `0.6.1-text.1`

```sh
npm ci
npm start
```

`npm test` 运行离线测试，`npm run build` 构建，`npm run pack` 生成未签名的 Windows 开发包。新版不自动迁移旧版数据。

[依赖清单](package.json) · [Earendil Pi 第三方许可](LICENSE.pi)

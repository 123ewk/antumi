# Antumi 数据包模板

最小的数据包：只带数据，不含代码，没有 `entry`，运行时也不需要 SDK。manifest.json 里有名称、说明、空的访问清单、一条技能（`skills/hello-skill/SKILL.md`）和一条斜杠命令。

复制到独立仓库，改 manifest.json 的插件 ID、名称、说明，技能目录名要与 SKILL.md 里的 `name` 一致；技能、斜杠命令、MCP 服务和宠物各写在 `contributes` 对应的键里。字段和限制见 [插件文档](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md) 的「数据贡献」。

```sh
npm install ./vendor/antumi-plugin-sdk-0.10.0.tgz   # SDK 发布到 npm 前；之后 npm install 即可
npm run check
```

SDK 只在构建时用来校验 manifest。构建生成 dist/plugin/ 和 dist 下带版本号的 ZIP；在 Antumi「设置 → 插件」安装其中任一个，或打开开发者模式直接加载源码目录。发布前把 engines.antumi 改为实际验证过的宿主版本范围。

# 学习工具箱 · 独立学习版

本项目是 [chenni0828/chaoxing-edge-toolbox](https://github.com/chenni0828/chaoxing-edge-toolbox) 的独立分支。0.5.0 起以独立资料工作台为正式分发形式：本地题库、文档导入、离线 OCR、收藏笔记与模型配置。不是学习通或浙学的官方产品。

## 安装与更新

1. 在[本仓库 Releases](https://github.com/tiedan6273-spec/chaoxing-edge-toolbox/releases) 下载 `chaoxing-edge-toolbox-X.Y.Z.zip` 附件（不是 Source code）。
2. **从 0.4.x 或其他旧版首次迁移**：将 ZIP 解压到一个新的固定目录。在 `edge://extensions`（Chrome 为 `chrome://extensions`）打开开发人员模式，点击「加载解压缩的扩展」，选择直接含 `manifest.json` 的目录。先保留原目录及原扩展；不要将新旧文件混合。同一新版后续更新再使用新的干净文件夹内容替换，保留该新版的安装路径。
3. 在旧版中手动导出你自己的题库、收藏和笔记备份；在新版「收藏与笔记」中预览后恢复。新安装项不会自动获得旧数据，密钥可重新配置。勿先卸载旧版。
4. 点击扩展图标 → 打开资料工作台。新版采用独立扩展页面，没有学习平台页面入口、网页内容脚本或自动学习/作答流程。

## 常用入口

| 想做什么 | 去哪里 |
| --- | --- |
| 整理个人 PDF、图片、TXT 或 DOCX | 导入与题库：预览并校对后入库；离线 OCR 需要人工复核。 |
| 管理个人收藏、笔记、错题与掌握状态 | 收藏与笔记：支持旧备份迁移及完整本机备份。 |
| 设置服务商、查看模型和用量 | 模型与备份：可主动查询所选服务商的模型列表，也可以手填；费用为本机估算。 |
| 核对安装版本 | 版本：手动检查正式 Release 并查看下载链接。 |

## 0.5.0 变更

- 独立资料工作台，模块按需加载，不访问学习平台页面。
- 在模型设置中新增明确操作后查询可信 HTTPS 服务商模型列表；可手填、不自动保存。
- 笔记草稿能在列表刷新后保留，发生跨窗口版本冲突时不静默覆盖。
- 导出含明文凭据的配置前确认，恢复预览列出将申请的 HTTPS 服务域名。
- 统一正式构建入口与分发资产检查，保持 Manifest、版本、Git 提交、引用资源及许可证一致。

## 隐私和历史兼容性

- 模型查询仅发送选定服务商的必要授权信息，不携带题目或浏览器 Cookie。模型连通性测试可能产生少量费用。
- 资料、题库与笔记默认保存在本机。个人数据、浏览器配置和凭据不得提交仓库。配置导出可能有明文密钥，请妥善保管。
- 本版本不会读取或操作学习平台网页，不提供过去的网页面板、自动任务或自动答题功能。历史源文件、旧标签和历史说明均保留；[0.4.8 的完整原始 README](https://github.com/tiedan6273-spec/chaoxing-edge-toolbox/blob/39d16b9a0c63/README.md) 仅用于历史参考。

## 开发与检查

Node.js 22.13+，推荐 24。执行 `npm ci` 后，`npm run check` 运行 TypeScript、ESLint 和必要核心冒烟；`npm run build` 生成独立学习版测试 ZIP。`npm run package` 先检查再打包。`node scripts/build.mjs --formal` 要求干净工作树以及与 package.json 版本对应且指向当前提交的标签。所有构建产物在 release/local 下按次隔离。main 和版本标签的 CI 均仅构建独立学习版，不自动覆盖 Release。

实际入口位于 `src/standalone/`，共享模块按功能组织在 `src/features/`，测试集中在 `test/`；原网页相关源码和旧测试作为历史资料保留，不是新版的构建入口。

## 许可与署名

原作者 **chenni0828**，项目名 **学习工具箱（chaoxing-edge-toolbox）**。本分支按 [GPLv3](LICENSE) 分发，保留原作者及[原仓库](https://github.com/chenni0828/chaoxing-edge-toolbox)署名；第三方组件与分发要求见 [NOTICE](NOTICE)。

# 项目索引

> 状态：生效中
> 摘要：docs/ 全部文档的总目录，进项目先看这里

**项目一句话**：个人使用的 Codex 多片段视频制作工作台。

**代码在哪**：`server.mjs` 和 `public/`

---

## 清单

| 文档 | 状态 | 说明 |
| --- | --- | --- |
| [NOW.md](NOW.md) | 生效中 | 当前进度快照与断点，新会话从这里接上 |
| [projectneed.md](projectneed.md) | 生效中 | 多片段独立制作、返工与整片导出的验收范围 |
| [0001-local-codex-runner.md](decisions/0001-local-codex-runner.md) | 生效中 | 本地 Codex 执行和工作副本 |
| [0002-adopted-clip-versions.md](decisions/0002-adopted-clip-versions.md) | 生效中 | 片段独立生成候选版，整片使用用户已采用的各段版本 |
| [0003-reversible-clip-removal.md](decisions/0003-reversible-clip-removal.md) | 生效中 | 从成片编排移除分镜时保存其设计、生成版本和原位置 |
| [0004-project-deletion.md](decisions/0004-project-deletion.md) | 生效中 | 显式确认后移除项目信息和该项目的本地文件 |
| [0005-reference-shots.md](decisions/0005-reference-shots.md) | 生效中 | 参考视频按画面变化拆镜，收藏的镜头可在多个项目中引用 |
| [0006-storyboard-chat.md](decisions/0006-storyboard-chat.md) | 生效中 | Codex 根据整片设计选镜，用户逐镜应用建议，服务端检查字段原值 |
| [0007-storyboard-draft-progress.md](decisions/0007-storyboard-draft-progress.md) | 生效中 | 展示 Codex 的实际阶段，停止时取消执行并丢弃整批草稿 |
| [0008-home-project-actions.md](decisions/0008-home-project-actions.md) | 生效中 | 两种创建方式共用分镜数量，删除结果在项目列表反馈 |
| [0009-clip-production-entry.md](decisions/0009-clip-production-entry.md) | 生效中 | 分镜自动保存，片段按制作进度显示设计、视频和版本对比 |
| [0010-project-character-image.md](decisions/0010-project-character-image.md) | 已废弃（被 0012 取代） | 起草与逐镜生成使用同一张项目主角图 |
| [0011-storyboard-discussion-entry.md](decisions/0011-storyboard-discussion-entry.md) | 已废弃（被 0013 取代） | 分镜方案先于整片预览展示，讨论入口紧邻方案标题 |
| [0012-asset-library.md](decisions/0012-asset-library.md) | 生效中 | 素材库统一管理人物和参考分镜，项目用一张主图和可选补充视角 |
| [0013-storyboard-panel.md](decisions/0013-storyboard-panel.md) | 生效中 | 分镜面板统一标题和镜头列表，讨论与新增使用同组文字操作 |
| [0014-action-review.md](decisions/0014-action-review.md) | 生效中 | 按完整动作生成待审片段，由用户逐段确认后入库 |
| [0015-remove-reference-assets.md](decisions/0015-remove-reference-assets.md) | 已废弃（被 0017 取代） | 删除素材库条目后保留既有分镜引用并支持撤销 |
| [0016-clip-media.md](decisions/0016-clip-media.md) | 生效中 | 通过可试看的素材列表选择视频，每镜可另附一张照片供生成和返工使用 |
| [0017-confirm-reference-deletion.md](decisions/0017-confirm-reference-deletion.md) | 生效中 | 素材删除使用确认弹窗，删除后无法恢复到素材库 |
| [0018-clip-generation-progress.md](decisions/0018-clip-generation-progress.md) | 生效中 | 项目页显示服务端的镜头生成状态，点击分镜可回到该次任务的运行记录 |
| [0019-resume-storyboard-drafts.md](decisions/0019-resume-storyboard-drafts.md) | 生效中 | 同一标签页刷新后接回起草任务，停止由用户明确触发 |
| [0020-project-preview.md](decisions/0020-project-preview.md) | 生效中 | 项目页提供单镜和已有片段试看，播放器按需展开 |
| [0021-project-aspect.md](decisions/0021-project-aspect.md) | 生效中 | 项目画幅从分镜起草传递到渲染、返工和导出 |
| [0022-home-project-library.md](decisions/0022-home-project-library.md) | 生效中 | 空库直接创建，有项目时优先展示项目列表 |
| [action-review.md](design/action-review.md) | 生效中 | 参考素材的导入队列、动作识别与逐段审核 |
| [multi-clip-workbench.md](design/multi-clip-workbench.md) | 生效中 | 项目页编排与播放整片，片段页设计对应版本的返工 |
| [WORKFLOW.md](WORKFLOW.md) | 生效中 | 从领需求到提交的流程、提交信息规范，以及每一步该动哪个文档 |
| [writing-rules.md](writing-rules.md) | 生效中 | 文档书写规范：分层、状态行、什么能改什么不能改 |
| [decisions/README.md](decisions/README.md) | 生效中 | ADR 目录的收录边界与命名规则 |
| [design/README.md](design/README.md) | 生效中 | 定论设计的收录边界 |
| [refactor/README.md](refactor/README.md) | 生效中 | 重构专项的收录边界与开工前置条件 |
| `templates/` | — | 6 份模板：adr / prd / design / refactor / milestone / incident。目录本身无状态，模板自带的 `草案` 是占位提醒 |

`decisions/`、`design/`、`refactor/` 下每新增一份文档，就在这里补一行——格式是「链接 + 状态 + 说明」，状态照抄该文档头部的 `> 状态：`，说明照抄 `> 摘要：`。改名或删文档同样要回来改这张表。

---

## 怎么读这个目录

1. 第一次接触项目：`projectneed.md` → `decisions/` 按编号顺序读 → 关心的模块进 `design/`。
2. 接着上次做：直接读 `NOW.md`。
3. 找不到东西：`design/` 和 `decisions/` 的 README 写了各自的收录边界。

## 阅读顺序建议

新会话开工前：`NOW.md` → 与本任务相关的 ADR → 相关设计文档。**不要跳过 ADR 直接改设计**，里面的备选方案表会告诉你哪些路已经验证过走不通。

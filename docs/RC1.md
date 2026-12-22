# ProofDeck RC1 版本核验与测评

此页是上一版的记录。当前交付请参阅 [RC2 逐题诊断与中断核对](RC2.md)。

这是待验证的本地源码候选版。它合并了 GitHub 主分支快照之后的九次本地改动和一组 Sol 测评改动。RC1 新增版本核验、启动标识、离线回归和评分工具，财务判断、检索和模型逻辑保持不变。公开主分支与历史测评目录均独立保留。

## 安装和比对

Windows x64 验证环境使用 Node.js 24.14.1、npm 11.11.0。完整解压后，在有 package.json 的目录运行。

```powershell
node scripts/rc.mjs --source-only
npm.cmd ci --ignore-scripts --no-fund --no-audit
npm.cmd run rc:verify
npm.cmd run rc:smoke
```

首次安装需要可用的依赖来源。已准备本地 npm 缓存时可在 ci 中加 --offline 和 --cache。启动本地工作区用 npm.cmd start。两个单文件 HTML 仅演示内置案例。源码包不含依赖目录、用户项目、API 密钥、在线回执、测试用公开财报或新模型结果。

- [release-lock.json](../release-lock.json) 记录 GitHub 快照、阶段九提交、源码清单、依赖锁、数据库迁移、提取器、模型别名和提示词标识。RC1 标识统一 UTF-8 文本的 CRLF/LF，二进制按原字节校验。PD1 标识保留历史测评程序的字节算法，供跨批次区分。使用交付 ZIP 应同时对上两个标识。
- rc:verify 检查清单内容、额外的应用源码及当前平台安装包版本。启动打印标识，若不一致则告警，仍允许开发调试。正式测评前应单独通过 rc:verify。仅在准备新候选版并审核新增文件后重新生成锁。校验清单用于检测变化，不能认证发布者。
- rc:smoke 在临时目录新建项目、导入测试 PDF、分析、停止服务、复制整份数据、重启后导入补充说明、校验 SQLite 与文件内容，再从隔离备份恢复，复查证据编号、原文页和离线检索。可传入已安装和构建的旧版根目录以实测升级，例如 npm.cmd run rc:smoke -- ..\base。不传时仅测同版重启。此命令不连接真实项目库。
- 真实数据迁移前关闭程序并完整备份对应数据目录。默认中文目录为 data，英国版为 data/uk，自定义路径以 PD_AI_DATA 为准。在独立副本验证后再切换。旧版回退时使用升级前的副本。

## 回归与错误拦截

```powershell
node --import tsx start.mjs --build-only
node --import tsx web.mjs --build
node --require ./scripts/phase3-offline.cjs --import tsx --test --test-isolation=none "tests/*.test.mjs"
npm.cmd run --silent eval:controls -- --gate
```

最后一条将 12 种概念分别以中英四种输入输出组合送入现行分析流程，每组一条正确陈述和一条错误陈述，模拟复核器一律同意。任何漏拦或误拦均返回非零退出码。若注入失败则报错，不记作成功拦截。结果只描述这些已知样本上的规则行为。相关数据见 [seed-controls.json](../apps/gateway/eval/seed-controls.json)。

如另有与 [scorecard-plan.json](../apps/gateway/eval/scorecard-plan.json) 哈希一致的八份 PDF，可将 PROOFDECK_PUBLIC_PDFS 设置为该目录，再执行以下固定样本的 20 轮离线流程。

```powershell
node --require ./scripts/phase3-offline.cjs --import tsx tests/phase9-campaign.mjs
```

## 已有 Sol 批次的只读核对

以下命令只读指定批次，不发请求。将示例路径替换为本机日志位置，输出保存在源码目录之外。使用 PowerShell 7 和 UTF-8。

```powershell
$run = '..\public\sol-followup'
npm.cmd run --silent eval:scorecard -- $run
npm.cmd run --silent eval:scorecard -- $run --template | Set-Content ..\review.json -Encoding utf8
npm.cmd run --silent eval:scorecard -- $run ..\review.json
```

测评记录需包含同一版本的清单、运行状态、逐题结果、预算流水和请求回执。未结清、重复、错序或冲突的记录不能用于评分。仅评分核对通过的批次，HTTP 成功率不能用于推算全部服务可用性。补测批次只算自己的题，不能与不同版本合并成一次完整测试。

- “终态”包含完整、部分和未交付。中断与尚未开始另列。响应时间只算终态题。每份完整答案的估算成本包含失败和中断开销，不含其他批次预留费，最终以账单为准。
- 模板按题目、答案摘要和引用数量绑定。reviewer 可为 ungraded、analyst-assist、human、adjudicated。人工复核时应先独立按原文定标准，再看答复。fields 的各项可用 correct、wrong、critical、missing 或 null。其中 critical 指会改变业务判断的错误。missing 是应答却漏答，null 表示未评。
- knownFactCoverage 统计已答事实占已评可确认事实的比例，knownFactAccuracy 只在已答事实中统计正确比例。uncertaintyHandled 单列材料不足时是否恰当保留判断。补充其他题时按审核范围增加字段并在计划中明确不确定项。没有分母时输出 null。核对 pendingFields、tasksWithFieldLabels 和待复核数量后再引用比例。
- sourceVerdicts 按 findings 顺序将每条的 sources 展开，逐处填 true、false 或 null。原文定位率与语义支持率分别报告。usable 按整题是否可用于下一步核查填写。未完成整批可用性复核时，不报告每份可用答案成本。
- [sol-baseline-review.json](sol-baseline-review.json) 只适用于旧版 PD1-f1d97ef5f574 的原始 15 题记录。此辅助抽核在读过答案后形成，覆盖 4 道事实问答。GitLab 两季公告各第 1 页，禾赛季报及授予公告各第 1 页，Hugy 财报第 7–8 页，CrowdStrike 公告第 1、27 页。已核 17 项事实与 2 项证据边界。其余内容、50 处引用语义与 14 道题的专业可用性均未作独立人工评级。新批次请重新生成模板。

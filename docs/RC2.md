# ProofDeck RC2 · 逐题诊断与中断核对

本地候选版，基于 RC1 提交 b0b2d33。诊断结果与模型质量分别验收。保留原来的三次请求上限、预算控制与财务判断规则。尚未在 RC2 上发起付费测评。

## 复现

在 Windows x64 + Node 24 环境解压到空目录。如已有依赖缓存，可在安装命令加 --offline 与 --cache。

```powershell
node scripts/rc.mjs --source-only
npm.cmd ci --ignore-scripts --no-fund --no-audit
npm.cmd run rc:verify
npm.cmd run rc:smoke
node --import tsx web.mjs --build
node --require ./scripts/phase3-offline.cjs --import tsx --test --test-isolation=none "tests/*.test.mjs"
```

如已另行保存与 scorecard-plan.json 哈希一致的八份公开材料，可用 --trace-test 向真实检索与校验流程注入故意写错的模拟回答。命令不会请求模型。它验证 18 个情景的记录链路，所有结果标为 synthetic-trace-test，不纳入在线得分。首次输出位于材料目录下的 trace-test，重复执行新建目录。

```powershell
$docs = '..\public'
node --require ./scripts/phase3-offline.cjs --import tsx apps/gateway/eval/public-analyst.ts $docs --trace-test
npm.cmd run --silent eval:controls -- --gate
```

最后一项只测业务规则拦截能力。RC1 已知有 41 条错误样本会漏过，放行标准仍是全部拦截且正确陈述不被误拦。不要因为阶段诊断通过就跳过这项检查。

## 旧批次只读复核

[sol-diagnosis.json](sol-diagnosis.json) 是旧版 PD1-f1d97ef5f574 的脱敏索引，逐题包含首轮入选的摘录编号、回执费用估算、历史失败代码和保留结果。回执号、原文、问题正文和完整回答均不在索引内。第一轮输入通过摘要核对，无法从旧记录恢复后续原始草稿。每题索引分别从 E1 开始，跨公司不能直接对齐相同编号。

若本机保存了原始批次，可使用以下只读命令。传入第二个目录时会重新计算首轮提示词摘要，不匹配即拒绝。没有相应输入时省略该参数，旧版首轮选择标为未记录。金额用整数微美元存储，除以一百万换算为美元。

```powershell
$run = '..\public\sol-followup'
npm.cmd run --silent eval:recovery -- $run
npm.cmd run --silent eval:diagnose -- $run ..\public\export
npm.cmd run --silent eval:scorecard -- $run docs/sol-baseline-review.json
node --require ./scripts/phase3-offline.cjs --import tsx tests/rc2-replay-display.mjs $run
```

如测试环境另有 Playwright 和 Chromium，可用 node --import tsx tests/rc2-retry-browser.mjs $run 进行组件级点击测试。浏览器断网，使用模拟重试回调。可用 PD_TEST_CHROMIUM 指定本机测试浏览器。组件回放模拟引文可用和被撤回两种场景，不重建历史用户会话。

## 每道新测评题怎样追踪

逐题 JSON 的 diagnostic 仅由公开基准程序生成。个人工作区不启用此记录器，常规分析接口不返回草稿或此诊断对象。

| 字段 | 可以核查的内容 |
|---|---|
| retrieval | 每次准备输入的轮次、阶段、摘要、文件索引、页码和入选段落。attempt 区分离线、已有回执、未发送和未确认。命中摘录不代表已经正确理解。 |
| structure 和 claim | 返回格式、原始提交位置、是否填写合法类型、文本和来源字段、引用编号、声明摘要及本地校验结果。r2.f0 表示第 2 轮原始数组第 1 条。 |
| validation | 排序和分配栏目后的索引、对应声明和实际拦截阶段。缺少栏目时允许没有来源声明。 |
| review | 复核输入位置、对应声明、逐条意见、整体覆盖情况及有无改稿机会。r2.edit0 表示第 2 轮给第 1 条提出的修订，需再次复核。 |
| final | 最终返回的声明编号、复核通过状态、证据缺口数、仅显示摘录或无内容、停止原因。最终交付仍受界面上的实时引用授权约束。 |
| costsMicros | 每次调用的本地估算。没有可确认用量时为 null，须与预算日志和回执复核。 |

默认诊断不含模型原文。仅在预先批准的八份公开材料上，若测评环境显式设置 PROOFDECK_PUBLIC_DRAFTS=1，在线测评会将截断并过滤常见敏感模式的分析和核验建议另存到本地逐题 public-drafts.jsonl。过滤不能保证移除所有敏感内容，不得放入共享包。离线模拟答复可从 trace-probe.ts 还原。历史数据不会自动补齐。

## 中断与费用

- 已结算步骤按回执核对并估算。出现未闭合预留或没有有效回执时，费用未知，先对账。程序不会把未知金额按零处理后自动重试。
- 发送前超出预算时，当前步骤不会发出。已完成请求仍计入批次估算。RC1 旧流水未记下被阻止的动作类型时，保留 unrecorded。
- eval:recovery 在预算流水可读时可独立核对，不给出自动重发授权。eval:diagnose 与 eval:scorecard 需要更完整的状态、输入及回执记录。复核失败时不打分。
- 历史批次总计 39 个回执、估算 0.812526 美元，仅指该批。此前预留费用、实际账单、用户授权上限分别管理。本次没有执行付费补测。
- 界面会在重试前显示已有响应次数或费用未知提醒。页面重试重新发起分析，费用取决于实际响应。历史记录与用户工作区保留在原目录，未随源码交付。

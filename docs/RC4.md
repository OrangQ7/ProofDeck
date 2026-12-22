# ProofDeck RC4 · 检索、回答与复核

基于 RC3 提交 89b8a54 的本地候选版。没有发布到 GitHub 或生产环境。使用 RC4 测试时保留历史目录，不要拼接不同版本的题目得出新版完成率。

## 回答流程

- 按复合问题中的指标整理检索线索。保留现有表格行、列期间、币种、量级和冲突检查，补充同页定义脚注及跨行金额的限定词。脚注只给检索提示，不能替代原文引用。
- OpenAI 请求按模式使用严格 JSON Schema。反方质疑仅接受 objection 和 rebuttal，投资论点要求 thesis、condition、falsifier。引文在本地逐条核验。文档名称和类型改为按版本编号引用，显示与诊断使用原始名称。请求限额估算纳入结构定义。
- 首轮使用已整理材料作答。初稿通过本地校验后，第二次请求逐条复核。仅在缺少语境且复核提出合格修订时，允许第三次请求重审修订。若初稿本地校验失败，第二次用于修复，第三次仍须复核。拒绝、格式异常或调用失败不放行待审文本。
- 对可识别的多指标事实问题再次检查正文。未交代的字段会标记为不完整，列出缺口。明确回答无法确认并提供核验路径与遗漏不同。此检查只覆盖预定义指标和部分中英文比较句，无法证明未经人工复查的答案在语义上完整。

## 安装与离线复现

解压至新目录。Windows x64，Node 24，已安装依赖时可直接验证。

```powershell
node scripts/rc.mjs --source-only
npm.cmd ci --ignore-scripts --no-fund --no-audit
node scripts/rc.mjs
node --import tsx start.mjs --build-only
node --import tsx web.mjs --build
node --require ./scripts/phase3-offline.cjs --import tsx --test --test-isolation=none "tests/*.test.mjs"
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --seed --gate
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --phrasing --gate
```

另备与 apps/gateway/eval/scorecard-plan.json 匹配的八份 PDF。外部原件、个人材料、密钥、付费日志均不在包内。

```powershell
$docs = '..\public'
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --public $docs --gate
node --require ./scripts/phase3-offline.cjs --import tsx scripts/rc4-replay.mjs $docs
node --require ./scripts/phase3-offline.cjs --import tsx apps/gateway/eval/public-analyst.ts $docs --trace-test
```

## 证据与限制

开发集来自此前公开材料的 18 份人工样稿。原始提示摘要与存档逐一匹配，仅按文件、页面、原文重定位证据编号。GitLab 两项同页重复的重组费用按经营利润调节表的标题消歧。新样本保存重定位后的引用摘要，旧复核意见没有沿用。第一组测试注入样稿并模拟全通过，第二组模拟全驳回。模拟结果仅验证程序行为。正常模型回答、真实复核质量、定价、响应时间和当前模型对结构约束的实际支持仍待在线确认。

## 仅补历史未发送任务

--remaining 用于独立存放原 15 题批次之后尚未发送的 3 题。先核验历史构建、材料、39 份已结算请求、任务顺序和预算流水。旧批次按 1 美元预留，新批次最多 1 美元本地估算，合计最多 2 美元。未解决的预留或已有补测目录都会阻止重复发起。服务商实际金额须按账单核对。运行中断后切勿删除结果目录，先核对预算流水和已有回执。

若确需执行已授权的三题，在有旧账本和八份原件的原始 public 目录使用下列命令。执行时会产生 API 费用。它不会重新发送此前的 15 题，也不等同于在同一构建上重新验收 18 题。

```powershell
node --import tsx apps/gateway/eval/public-analyst.ts $docs --remaining
node --import tsx scripts/scorecard.mjs "$docs\sol-remaining"
```

完整新批次须另行确认重跑范围和预算。保留三次请求上限，不以降低校验强度换取表面完成率。

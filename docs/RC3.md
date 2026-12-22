# ProofDeck RC3 · 业务口径校验

基于 RC2 c6ab36b1 的本地候选版。只在独立副本开发。没有改变模型、单题调用上限、预算、数据库结构或承诺的上线状态。补丁以原始项目快照 ec0149f 为起点，适合与该快照文件树一致的干净副本。整包从空目录解压，不要覆盖有本地数据的安装目录。

## 判断规则与边界

- 在明确的数字附近提取业务类型、金额、币种、量级、正负方向、所属轮次和事实状态。对同一处引文核对这些维度。签约、回款、商机、订单、出货、试点、付费、MRR、ARR、净新增 ARR、意向和到账分别处理。已有时间、表格、币种、引用核验仍保留。
- 研究问答同时检查正文和核验建议。无金额的肯定句另检查试用转付费、管线转订单、合同转回款和融资交割。对索取材料或不确定性的表达单独处理。初筛按所引证据检查评价和补件，按模块非公开线索证据检查摘要与关键风险。只作为线索的公开信息不能为打分背书。
- 初筛模块复用旧回答前按当前规则再检查，发现不符不自动再次扣费重试。汇总前重新读取模块输入，已改变的批次不产生新评分。工作区与列表隐藏已失效的评分，保留原始运行记录。未批量重写历史投委会文件、下载内容或人工决策。
- 这是针对明确错配的规则校验。涉及未识别表述、省略单位、跨段指代、多实体和隐含换算的事实仍需独立复核。新增文件对既有主张的间接影响需要重新初筛。不存在对任意文本的准确率保证。

## 从干净目录复验

Windows x64 和 Node 24。只运行离线测试。安装依赖时可使用本地 npm 缓存。

```powershell
node scripts/rc.mjs --source-only
npm.cmd ci --ignore-scripts --no-audit --no-fund
node scripts/rc.mjs
node --import tsx start.mjs --build-only
node --import tsx web.mjs --build
node --require ./scripts/phase3-offline.cjs --import tsx --test --test-isolation=none "tests/*.test.mjs"
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --seed --gate
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --phrasing --gate
```

另备与 apps/gateway/eval/scorecard-plan.json 文件名和摘要完全相同的 8 份公开 PDF。为控制体积且避免转发原件，源码包不含这些外部 PDF。以下两项验证使用同一批原件，各自有独立断言。

```powershell
$env:PROOFDECK_PUBLIC_PDFS = '..\public'
node --require ./scripts/phase3-offline.cjs --import tsx scripts/scope-controls.mjs --public $env:PROOFDECK_PUBLIC_PDFS --gate
node --require ./scripts/phase3-offline.cjs --import tsx tests/phase9-campaign.mjs
```

## 如何理解结果

48 组既有中英对照含同类错配的多种语言组合，另有 20 组对照来自 5 家公司的公开材料。每组在正文和核验建议各注入一次正确版本及一次错误版本。模型与复核器由固定测试响应代替，复核器对收到的内容一律放行，以便检验本地规则。--gate 要求四个方向全部符合预期，公共材料组还核对每段引用的文件、页码和原文摘要。

新增 24 组是内部编写并在改规则前固定的措辞，SHA-256 为 f057dfbb9f40de1401485a0d15db3a1c55372a97c45d2855531d765c37c54eb5。首测正确正文保留 21 组，错误正文及错误建议均拦截 23 组。修正首测暴露的问题后，这批样本仅作为回归集。首测未单独衡量正确建议保留率。独立未见材料的验证仍待进行。

下一阶段继续检查检索召回、回答结构、修复和复核次数、真实用户的问题覆盖率。不要把离线注入通过率当作在线任务成功率。

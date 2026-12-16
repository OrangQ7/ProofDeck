# 金融模型回归测试

在项目目录运行 `npm run test:finance`。测试使用公开融资数字和合成情景复算投后估值、持股、稀释、退出分配和基金现金流。以下资料记录测试数据的来源与假设。融资报道不能替代交易协议，计算通过也不能证明预测准确。未对任何机构出具审计意见。

## 关键问题与处理

| 复现条件 | 旧版风险 | 修复与复核 |
|---|---|---|
| 退出指标 1M、2 倍、5 年、折现率 25%、未来稀释 20%、本轮 2M、本基金 1M | 先舍入到 0.52M 后出现需持股 192.31% | 现值 0.524288M，低于整轮金额。所需股比及隐含投前返回空，禁用此估值带和综合判断，停止相关敏感性试算。另测现值刚好等于融资额及高出 1 单位货币。 |
| 情景加权现值无法覆盖融资 | 负投前被截成零参与比较 | 单列不可行状态，排除无效区间。四情景概率不平衡时拒绝计算。 |
| 折现投后 4,000、本轮 2,000、拟投 1,000 | 以百万为单位提前取两位小数会把投后变成零 | 投前 2,000、所需持股 25%。折现、加权、同业折扣、评分系数和每股价值保留计算精度。 |
| 公司披露 2M 而基金拟投 3M | 以拟投额覆盖整轮融资 | 保存披露的整轮 2M，标注拟投金额冲突。修正为 1M 并读取后，在 8M 投前下持股 10%。 |
| 单张投后 SAFE，375,000 本金、15M 上限，其后新增投资人占 20% | 旧计算统一使用投前口径，得到约 1.95% | 新增投前与投后上限选项。投后口径按 2.5% 再稀释至 2.00%。旧记录默认投前，相关旧单据需人工选对口径并保存。 |
| 历史 A 轮、上一轮、老股转让、范围金额、币种错误 | 可能误填为当前增资或投前估值 | 历史披露与当前融资分离。二级转让、币种不符和冲突金额不进当前轮次。复杂混合融资需拆分确认。 |
| Series D、E、F、G | 未命中阶段时回退到种子轮参数 | 后期轮映射到成长阶段。阶段基准、退出倍数及折现率只作假设，不能替代市场数据。 |
| 基金单笔首投达到或超过平均投后 | 不可行的配置仍可显示回报 | 前端提示并阻止保存，服务端拒绝保存，比较表隐去不可行方案收益，停算对应信贷 IRR。 |
| 默认同业或缺交易来源 | 直接调用引擎可能产出综合判断 | 缺少来源、实际可比倍数、合适的指标或净现金桥接时，抑制综合定价。 |

## 真实交易基准

金额均为百万，检索日为 2026-12-16。表中以整轮资金作为一个假想投资人来核对整轮占比，单一投资人的投资额另在压力测试中设置。除非另有说明，假设同价新增普通股、无二级出售及额外转换。公开融资金额不能直接推断实际完全稀释持股。

| 公开融资 | 币种 | 投前 | 融资 | 投后 | 证据与限制 |
|---|---|---:|---:|---:|---|
| Monzo A | GBP | 24 | 5.987618 | 29.987618 | [Monzo 社区历史表](https://community.monzo.com/t/maintain-our-participation-resist-dilution/7622/26)列明三项，发帖者目前匿名，非审计报表 |
| Monzo B | GBP | 45.2 | 4.8 | 50 | 同一历史表，三项披露 |
| Monzo C | GBP | 65 | 22.25 | 87.25 | 同一历史表，三项披露 |
| OpenAI 2024-10 | USD | 150,400 | 6,600 | 157,000 | [公司公告](https://openai.com/index/scale-the-benefits-of-ai/)，投前反推 |
| OpenAI 2025-03 | USD | 260,000 | 40,000 | 300,000 | [公司公告](https://openai.com/index/march-funding-updates/)，投前反推 |
| Anthropic E | USD | 58,000 | 3,500 | 61,500 | [公司公告](https://www.anthropic.com/news/anthropic-raises-series-e-at-usd61-5b-post-money-valuation)，投前反推 |
| Anthropic F | USD | 170,000 | 13,000 | 183,000 | [公司公告](https://www.anthropic.com/news/anthropic-raises-series-f-at-usd183b-post-money-valuation)，投前反推 |
| Anthropic G | USD | 350,000 | 30,000 | 380,000 | [公司公告](https://www.anthropic.com/news/anthropic-raises-30-billion-series-g-funding-380-billion-post-money-valuation)，投前反推 |
| Cursor D | USD | 27,000 | 2,300 | 29,300 | [公司公告](https://cursor.com/blog/series-d)，投前反推 |
| Waymo 2026-02 | USD | 110,000 | 16,000 | 126,000 | [公司公告](https://waymo.com/blog/2026/02/waymo-raises-usd16-billion-investment-round/)，投前反推 |

后七笔只验证输入单位、算术与跨模块一致性。以已知投后减去融资额再相加，无法独立证明定价正确。脚本使用手工核对的关键数字，未自动读取上述网页，也没有调用真实大模型。

### 额外交叉核对

| 资料 | 核对内容 |
|---|---|
| [Sage 收购 ACCPAC · SEC p.6](https://www.sec.gov/Archives/edgar/vprr/0401/04012048.pdf#page=6) | £60.2M 企业价值加 £2.3M 净现金，股权价值 £62.5M |
| [Sage 收购 Simultan · SEC p.107](https://www.sec.gov/Archives/edgar/vprr/0500/05005756.pdf#page=107) | £10M 加 £0.7M，股权价值 £10.7M |
| [Spaten 与 Dinkelacker 啤酒业务 · SEC p.4](https://www.sec.gov/Archives/edgar/vprr/0303/03032220.pdf#page=4) | €477M 加 €45M，股权价值 €522M。以上三笔用构造的倍数和指标还原 EV，只测试 EV 到股权的桥接。 |
| [Intel 向 NVIDIA 发行股份 · 8-K](https://www.intc.com/filings-reports/all-sec-filings/content/0000050863-25-000204/intc-20251226.htm) | 50 亿美元除以 214,776,632 股，约每股 23.28 美元。以构造的数据单独核对发行股份单价，未计算 Intel 整体估值。 |
| [Revolut 员工老股转让](https://www.revolut.com/news/revolut_announces_secondary_share_sale_to_provide_employee_liquidity/) 与 [Stripe I 轮](https://stripe.com/newsroom/news/stripe-series-i-employee-liquidity) | 用简短改写文本检查二级出售、金额下限及未明确投前口径时不自动入模。 |
| [YC 标准交易说明](https://www.ycombinator.com/deal/) 与 [SAFE 说明](https://www.ycombinator.com/safe) | 单张投后 SAFE 示例。只核对已假设取得该上限的 375,000 部分，未模拟 YC 全部条款或真实公司成交。 |
| [SEC 优先股条款示例 p.76](https://www.sec.gov/Archives/edgar/data/1648799/000166516022003056/offeringmemoformc.pdf#page=76) | 对照非参与优先股在优先额和转普通股之间择高的计算逻辑。参与分配、上限、优先索取和分红使用模拟参数。 |

## 使用限制

- 基金模拟采用静态管理费和简化业绩分成，信贷线为半数延期、年息 6%、终值一次分配。实际基金应按各笔现金流和基金协议复核。
- 暂不覆盖复杂 SAFE 叠加、反稀释、各轮独立转换博弈、多级优先权与利息合同细节。投后 SAFE 仅提供单张场景。已经发生的融资和意向融资若混写在同一句，可能保守跳过。
- 敏感性图会省略任一端无法支持整轮融资的区间。模型默认值没有经过市场校准，仍须手工填入可比交易、收入、净现金、期限和退出假设。

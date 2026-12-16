import React,{useState,useEffect,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import {RecurringRevenue} from './apps/vc-web/src/components/RecurringRevenue'
import {OriginalPage} from './apps/vc-web/src/components/OriginalPage'
import {IcMemoModal} from './apps/vc-web/src/components/IcMemoModal'
import {vcApi} from './apps/vc-web/src/api'
import bundle from './case-cn.json'

const {pages,byId,states}=bundle
const d=states[1], ws=d.workspace
const [deck,finance]=['Chengchuan-Seed.pdf','Chengchuan-Finance.pdf'].map(n=>ws.conflicts.find(c=>c.metricKey==='arr').members.find(m=>m.evidence[0].materialTitle===n))
const gap=deck.normalizedValueNumeric-finance.normalizedValueNumeric
const usd=(n:number)=>'$'+n.toLocaleString('en-US')
const terms=ws.evidence.find(e=>e.quotedText.includes('Pre-money valuation'))
const nov=ws.mrrHistory.find(m=>m.period==='2026-11')
const proposal='请按客户列明 11 月尚未匹配的 '+usd(gap)+' 年化订阅收入，并附对应的合同编号、续签及回款记录。'
// This entry point is compiled separately. Only fictional, precomputed fixture data is available.
for(const [name,k] of Object.entries({ddWorkflow:'dd-workflow',waterfall:'waterfall',valuation:'valuation',diagnostics:'diagnostics',valuationDraft:'valuation-draft',decisionAnalysis:'decision-analysis',materials:'materials'}))vcApi[name]=async()=>structuredClone(d[k])
vcApi.originalPdfPage=async id=>pages[byId[id]]
function Source({id,close}){
 const e=ws.evidence.find(e=>e.id===id)
 const r=useRef<HTMLDialogElement>(null)
 useEffect(()=>{r.current?.showModal()},[])
 return <dialog className="cn-doc" ref={r} onClose={close} aria-labelledby="cn-source">
 <div><strong id="cn-source">{e.materialTitle} · 第 {e.locationValue} 页</strong><button className="btn-secondary" onClick={()=>r.current.close()}>关闭原文</button></div>
 <blockquote>{e.quotedText}</blockquote><OriginalPage item={e} zh/></dialog>
}
function Tour(){
 const [id,inspect]=useState(''),[added,add]=useState(false),[q,edit]=useState(proposal),[memo,preview]=useState(false)
 const [cheque,invest]=useState(1500000)
 const [msg,tell]=useState('')
 const [help,toggle]=useState(false)
 const [confirmReset,ask]=useState(false)
 function reset(){add(false);edit(proposal);invest(1500000);ask(false);tell('已恢复演示案例。')}
 return <main className="demo-stage cn">
  <header className="demo-line"><b>ProofDeck <span>DEMO</span></b><div>离线演示 · 虚构项目 · 美元 · 无需 API</div>
    <button onClick={()=>toggle(!help)} aria-expanded={help}>完整版怎么打开？</button>
    <button onClick={()=>added||q!==proposal?ask(true):reset()}>恢复案例</button>
  </header>
  {help&&<section className="demo-path"><p>使用自己的文件或切换 AI 时，请在完整版文件夹双击 Start-ProofDeck.cmd，保留启动窗口。本页的演示可单独使用。</p></section>}
  {confirmReset&&<section className="demo-path"><p>恢复后将清除本页的追问和试算。</p><button className="btn-secondary" onClick={()=>ask(false)}>取消</button><button className="btn-primary" onClick={reset}>确认恢复</button></section>}
  <div className="cn-head"><h1>澄川云服 <small>Chengchuan Cloud</small></h1><span>B2B AI　/　种子轮　/　2026 年 11 月</span></div>
  <section className="demo-path"><p role="status">{added?'已加入财务说明。点击下方金额核对两份原文，再改写补件追问。':msg+'先查看路演材料第 2 页，核对 11 月收入，再加入财务说明。'}</p>
    <button className="btn-secondary" onClick={()=>inspect(nov.evidenceId)}>查看第 2 页</button>
    {added?<button className="btn-primary" onClick={()=>document.getElementById('founder-question').focus()}>修改补件追问</button>:<button className="btn-primary" onClick={()=>add(true)}>加入财务说明</button>}
  </section>
  {added&&<>
   <section className="uk-compare">{[deck,finance].map((m,i)=><button key={i} onClick={()=>inspect(m.evidence[0].id)}><span>{i?'财务可匹配已签合同':'创始人年化口径'}</span><strong>{usd(m.normalizedValueNumeric)}</strong><small>{i?'财务说明 · 第 1 页':'路演材料 · 第 2 页'} ↗</small></button>)}
   <div><span>11 月待核差额</span><strong>{usd(gap)}</strong><small>合同编号缺失，回款情况待核实。</small></div></section>
   <section className="followup"><label htmlFor="founder-question">给创始人的补件追问 <small>仅在本页编辑，不会发送</small></label>
    <textarea rows={3} id="founder-question" value={q} maxLength={2000} onChange={e=>edit(e.target.value)}/>
    <div><span>关闭或刷新前，请下载简报保留修改。</span><button className="btn-primary" disabled={!q.trim()} onClick={()=>preview(true)}>预览 IC 简报</button></div>
   </section></>}
  <RecurringRevenue points={ws.mrrHistory} onInspect={inspect} zh/>
  <div className="cn-pair">
    <section className="panel"><h2>创始人披露的 ARR</h2>
      <strong>{usd(deck.normalizedValueNumeric)}</strong><p>11 月 MRR {usd(nov.amount)} × 12，不含一次性实施费。</p>
      <button className="btn-secondary" onClick={()=>inspect(deck.evidence[0].id)}>核对年化依据 ↗</button>
    </section>
    <section className="panel"><h2>持股试算 <button className="btn-secondary" onClick={()=>inspect(terms.id)}>融资条款 · 第 3 页 ↗</button></h2>
      <p>投前 $12m，本轮拟融资 $3m，按同股同价计算。试算不改动简报。</p>
      <label>拟投资额 {usd(cheque)} <b>投后持股 {(100*cheque/15000000).toFixed(2)}%</b>
      <input type="range" min="1000000" max="2000000" step="50000" value={cheque} onChange={e=>invest(Number(e.target.value))}/></label>
    </section>
  </div>
  <footer>Jessie Zhao 基于 NxcoreAI 的 EverRoom 改造 · 预置案例，仅供演示</footer>
  {id&&<Source id={id} close={()=>inspect('')}/>}
  {memo&&<IcMemoModal locale="zh" data={ws} run={ws.runs[0]} followup={q.trim()} onClose={()=>preview(false)}/>}
 </main>
}
createRoot(document.getElementById('root')!).render(<Tour/>)

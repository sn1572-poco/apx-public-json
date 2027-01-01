'use strict';
const get=async u=>{const r=await fetch(u,{cache:'no-store'});if(!r.ok)throw Error('取得失敗');return r.json()};
const el=id=>document.getElementById(id);
const labels={Core:'AP-X Core',Aggressive:'AP-X Aggressive',LeadingCandidate:'LeadingCandidate'};
const models={};
let confirmed=false;
const jst=v=>typeof v==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(v)&&Number.isFinite(Date.parse(v))?
 new Date(Date.parse(v)+32400000).toISOString().slice(0,19).replace('T',' ')+' JST':'未確認';
const selected=()=>Object.hasOwn(labels,location.hash.slice(1))?location.hash.slice(1):'Core';
const number=(v,d=2)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(d):'—';
const append=(parent,tag,text)=>{const node=document.createElement(tag);node.textContent=text;parent.append(node);return node};

function show(){
 const model=selected(),data=models[model];
 for(const name of Object.keys(labels)){
  const button=el('tab-'+name);button.className=name===model?'active':'';
  button.setAttribute('aria-selected',String(name===model));
 }
 el('rows').replaceChildren();
 if(!data){el('model-note').textContent=labels[model]+'：保存済みデータを確認中…';return}
 if(data.error){el('model-note').textContent=labels[model]+' UNAVAILABLE：'+data.error;return}
 const reference=model!=='Core'||!confirmed;
 const query=el('query').value.toLowerCase();
 const rows=data.rows.filter(s=>(s.code+' '+s.name).toLowerCase().includes(query));
 el('model-note').textContent=labels[model]+' ／ 評価日 '+data.day+' ／ '+data.label+
  ' ／ '+(model==='Core'?'全公開銘柄':'上位'+data.rows.length+'銘柄（順位対象'+data.rankedCount+'銘柄）')+
  ' ／ 表示 '+rows.length+'件'+(data.predictedAt?' ／ 予測保存 '+jst(data.predictedAt):'')+
  (data.otherDay?' ／ 日次Coreとは評価日が異なる保存済み予測です':'')+
  (reference?' ／ 判定は記録時点の参考値です':' ／ BUY は日次の候補です');
 for(const s of rows){
  const tr=document.createElement('tr');
  for(const value of [s.rank??'—',s.code+' '+s.name,number(s.score??s.coreScore??s.scores?.core),
   typeof s.confidence==='number'?number(s.confidence*100,1)+'%':'—'])append(tr,'td',value);
  const decision=append(tr,'td',reference&&s.executionDecision==='BUY'?'参考（記録時 BUY）':s.executionDecision||'—');
  if(!reference&&['BUY','WAIT','AVOID','UNAVAILABLE'].includes(s.executionDecision))decision.className=s.executionDecision;
  const cell=document.createElement('td');
  const reasons=Array.isArray(s.executionReasons)?s.executionReasons:[];
  const components=s.components??s.factors;
  if(reasons.length||components||s.scores||s.technicalComponents){
   const details=document.createElement('details');append(details,'summary','理由・因子');
   for(const reason of reasons)append(details,'p',String(reason));
   if(model==='Core'){
    const score=k=>Number.isFinite(s.scores?.[k])?number(s.scores[k]):
      (s.scoreAvailability?.[k]==='NOT_DEFINED_AS_NUMERIC_SCORE_IN_FORMAL_SPEC'||(s.scores?.[k]===null&&data.label==='配信 FORMAL'))?'正式配点なし':'未提供';
    append(details,'p','Execution 点数　'+score('execution')+' ／ Technical 点数　'+score('technical'));
   }
   if(components)append(details,'pre',JSON.stringify(components,null,2));
   cell.append(details);
  }else cell.textContent='—';
  tr.append(cell);el('rows').append(tr);
 }
}
for(const name of Object.keys(labels))el('tab-'+name).onclick=()=>{location.hash=name;show()};
el('query').oninput=show;
window.addEventListener('hashchange',show);
show();

async function experiments(o){
 try{
  let reference=o;
  if(o.publicationMode!=='FORMAL'){
   const formal=await get('../formal/latest.json');
   if(formal.evaluationDate!==o.formalState.evaluationDate||formal.status!=='FORMAL'||!formal.evaluationDate||formal.evaluationDate>o.evaluationDate||
      !/^[A-Za-z0-9_.-]+$/.test(formal.sourceRunId))throw Error('正式予測の参照先を確認できません');
   reference={sourceRunId:formal.sourceRunId,evaluationDate:formal.evaluationDate,
    artifacts:{validation:'formal/runs/'+formal.sourceRunId+'/validation.json'}};
  }
  if(!reference.artifacts.validation)throw Error('保存済み予測の参照先がありません');
  const v=await get('../'+reference.artifacts.validation);
  if(v.sourceRunId!==reference.sourceRunId||v.evaluationDate!==reference.evaluationDate||
     v.liveOrderAuthorized!==false)throw Error('保存済み予測の評価日・run IDが一致しません');
  showResults(v);
  for(const name of ['Aggressive','LeadingCandidate']){
   const m=v.models?.[name];
   models[name]=m&&Array.isArray(m.stocks)&&m.predictedAt&&
    (m.sourceRunId===undefined||m.sourceRunId===v.sourceRunId)&&
    (m.evaluationDate===undefined||m.evaluationDate===v.evaluationDate)?{rows:m.stocks,rankedCount:m.rankedCount,day:v.evaluationDate,
    predictedAt:m.predictedAt,label:'EXPERIMENTAL・保存済み予測',otherDay:v.evaluationDate!==o.evaluationDate}:
    {error:'この評価日のモデル出力がありません'};
  }
 }catch(error){
  for(const name of ['Aggressive','LeadingCandidate'])models[name]={error:'保存済みランキングを取得・検証できません'};
 }
 show();
}

function dateState(calendar,now){
 const local=new Date(now+9*3600000),today=local.toISOString().slice(0,10);
 const closed=d=>d.getUTCDay()===0||d.getUTCDay()===6||calendar.closed_dates.includes(d.toISOString().slice(0,10));
 const holiday=closed(local),minutes=60*local.getUTCHours()+local.getUTCMinutes();
 do{local.setUTCDate(local.getUTCDate()-1)}while(closed(local));
 const expected=local.toISOString().slice(0,10);
 if(!(expected>=calendar.first_date&&today<=calendar.last_date))throw Error('営業日情報の範囲外');
 return {today,holiday,expected,minutes};
}

function updateHealth(o,calendar,h,now){
 const {today,holiday,expected,minutes}=dateState(calendar,now);
 const fresh=expected===o.evaluationDate;
 const beforeDue=minutes<9*60+37;
 const age=h?now-Date.parse(h.checkedAt):NaN;
 const recent=h&&Number.isFinite(age)&&age>=0&&age<=90*60000&&
   new Date(now-age+9*3600000).toISOString().slice(0,10)===today;
 const matches=recent&&h.sourceRunId===o.sourceRunId&&h.evaluationDate===expected&&
   h.expectedEvaluationDate===expected;
 const fetchFailed=recent&&h.status==='FAILED'&&h.issues?.includes('MONITOR_FETCH_OR_SCHEMA_FAILURE');
 const receipt=h?.publicationReceipt;
 const verified=matches&&h.publicationMode==='FORMAL'&&h.liveOrderAuthorized===false&&
   /^[a-f0-9]{40}$/.test(h.monitoredCommit)&&receipt?.verifiedCommit===h.monitoredCommit&&
   /^[a-f0-9]{64}$/.test(h.artifactDigest)&&receipt.publicContentSha256===h.artifactDigest&&
   receipt.publishedAt===h.httpsObservedAt&&jst(receipt.publishedAt)!=='未確認'&&
   Date.parse(receipt.publishedAt)<=now&&Math.abs(Date.parse(receipt.publishedAt)-Date.parse(h.checkedAt))<=300000&&h.status==='HEALTHY'&&h.issues?.length===0&&
   h.publicationReceipt?.status==='HTTPS_VERIFIED'&&h.publicationReceipt.sourceRunId===o.sourceRunId;
 const formal=o.publicationMode==='FORMAL'&&o.formalEligibility?.allowed===true&&
   o.formalState.evaluationDate===expected&&o.coverage.unresolvedConflicts===0&&
   o.priceAsOf===expected&&o.coverage.highConfidenceRatio>=.95&&o.liveOrderAuthorized===false;
 const ready=!holiday&&fresh&&formal&&verified&&o.forecastPrepared===true;
 let status='監視確認待ち';
 if(holiday)status='休場日';
 else if(!fresh)status=beforeDue&&o.evaluationDate<expected?'朝の更新待ち':'更新遅れ';
 else if(!formal)status='正式版は保留';
 else if(ready)status='正式版・監視確認済み';
 else if(fetchFailed||(matches&&h.status==='FAILED'))status='監視エラー';
 el('fresh').textContent=status+' ／ 対象 '+expected+' ／ データ '+o.evaluationDate+
   (ready?'':' ／ 保存データの参照のみ');
 el('fresh').className=ready?'ok':'';
 const detail=h?.fetchDetail;
 const diagnostic=detail?[detail.source,detail.resource,detail.httpStatus?'HTTP '+detail.httpStatus:null,
   detail.attempts+'回試行'].filter(Boolean).join(' ／ '):h?.errorType;
 const monitor=holiday?'休場のため日次確認は対象外 ／ 直近 '+jst(h?.checkedAt):!h?'取得できません':
   fetchFailed?'監視データの取得・検証に失敗 ／ '+(diagnostic||'詳細未取得')+' ／ '+jst(h.checkedAt):
   !matches?'当日分の確認待ち（直近 '+jst(h.checkedAt)+'）':h.status+' ／ '+jst(h.checkedAt)+' ／ '+(h.issues||[]).join('、');
 el('monitor').textContent='外部監視　'+monitor;
 if(ready!==confirmed){confirmed=ready;show()}
}

async function showHolds(o){
 const box=el('holds'),body=box.querySelector('div');
 const current=o.publicationMode==='PROVISIONAL';
 try{
  const p=await get(current?'../'+o.artifacts.latest:'../provisional/latest.json');
  if(p.status!=='PROVISIONAL'||!Array.isArray(p.heldStocks)||!p.evaluationDate||
     (current?(p.sourceRunId!==o.sourceRunId||p.evaluationDate!==o.evaluationDate):p.evaluationDate>=o.evaluationDate))throw Error();
  const groups=new Map();
  for(const row of p.heldStocks){
   for(const reason of row.reasons){
    if(!groups.has(reason))groups.set(reason,[]);
    groups.get(reason).push(row.code+' '+row.name);
   }
  }
  if(!groups.size)return;
  box.querySelector('summary').textContent=(current?'今回の保留理由':'過去の暫定版の保留理由')+'（'+p.evaluationDate+'）';
  for(const [reason,stocks] of groups){
   const group=append(body,'details','');
   append(group,'summary',reason+'　'+stocks.length+'銘柄');
   append(group,'p',stocks.join(' ／ '));
  }
  box.hidden=false;
 }catch{
  if(current){box.querySelector('summary').textContent='保留理由の詳細を確認できません';box.hidden=false}
 }
}

function showResults(v){
 const box=el('results'),body=box.querySelector('div');
 const performance=v.performance;
 if(!performance?.summaries)return;
 const pct=n=>Number.isFinite(n)?(100*n).toFixed(2)+'%':'—';
 box.querySelector('summary').textContent='Core の事前予測成績 ／ 株価基準日 '+(v.outcomePriceAsOf||'未確認')+' ／ '+(v.validationStatus||'未確認');
 const scroll=append(body,'div','');scroll.className='scroll';
 const table=append(scroll,'table',''),head=append(table,'tr','');
 for(const label of ['対象','営業日','集計件数','開始日数','勝率','平均騰落率','日別平均','日別平均の95%区間'])append(head,'th',label);
 for(const group of ['BUY','top20','top100']){
  for(const n of [5,10,20]){
   const s=performance.summaries['PROSPECTIVE/Core/'+group+'/'+n];
   if(!s)continue;
   const row=append(table,'tr','');
   for(const value of [group==='BUY'?'BUY判定':group==='top20'?'上位20':'上位100',n,s.mature??'—',s.entryDates??'—',pct(s.winRate),
      pct(s.meanReturn),pct(s.equalSignalDateMean),s.signalDateClusterBootstrap95?.map(pct).join(' 〜 ')||'—'])append(row,'td',value);
  }
 }
 append(body,'p','成績更新 '+(v.performanceUpdateStatus||'未確認')+' ／ TOPIX比較 '+(performance.topix?.status||'未確認')+
   '。同じ銘柄を異なる日に選んだ場合も件数に含みます。実際の約定・口座損益とは異なります。');
 box.hidden=false;
}

Promise.all([get('../operations/latest.json'),get('../operations/calendar.json')]).then(async([o,c])=>{
 const q=o.coverage;
 el('state').textContent='配信 '+o.publicationMode+' ／ 高信頼度 '+(q.highConfidenceRatio*100).toFixed(2)+'% ('+q.highConfidenceCount+'/'+q.includedCount+') ／ 未解決 '+q.unresolvedConflicts+'件 ／ 正式最終日 '+o.formalState.evaluationDate+' ／ 保留理由 '+(o.formalEligibility.reasons.join('、')||'なし');
 el('clock').textContent='価格日 '+o.priceAsOf+' ／ 開示締切 '+jst(o.disclosureCutoff)+' ／ 更新08:45・再試行09:15・外部検査09:37 JST。';
 updateHealth(o,c,null,Date.now());
 const r=await get('../'+o.artifacts.ranking);
 if(!o.sourceRunId||!o.evaluationDate||r.sourceRunId!==o.sourceRunId||r.status!==o.publicationMode||
    (r.asOf??r.evaluationDate)!==o.evaluationDate||(r.evaluationDate!==undefined&&r.evaluationDate!==o.evaluationDate)||
    !Array.isArray(r.stocks)||(o.publicationMode==='FORMAL'&&r.stocks.length!==q.includedCount))throw Error('ランキング不一致');
 models.Core={rows:r.stocks,day:o.evaluationDate,label:'配信 '+o.publicationMode};show();
 showHolds(o);
 experiments(o);
 let h=null;
 let expiry;
 const refresh=()=>{
  clearTimeout(expiry);
  try{
   updateHealth(o,c,h,Date.now());
   if(confirmed)expiry=setTimeout(refresh,Math.max(1,Date.parse(h.checkedAt)+5400001-Date.now()));
  }
  catch{confirmed=false;el('fresh').className='';el('fresh').textContent='営業日情報を確認できません。参照のみ';show()}
 };
 setInterval(refresh,60000);
 document.addEventListener('visibilitychange',refresh);
 const poll=async()=>{
  try{h=await get('https://raw.githubusercontent.com/sn1572-poco/apx-public-json/apx-monitor-state/health.json')}catch{h=null}
  refresh();
 };
 setInterval(poll,5*60000);
 await poll();
}).catch(()=>{
 confirmed=false;
 el('fresh').className='';el('fresh').textContent='データ取得または整合性検証に失敗。最新ランキングとして利用できません';
 el('monitor').textContent='外部監視の確認を中止しました';
 for(const name of Object.keys(labels))models[name]={error:'日次評価の整合性を確認できません'};
 show();
});

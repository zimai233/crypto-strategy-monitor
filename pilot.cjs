const {current,eligible,candidates,engine}=require("./market.cjs");
const defaults={symbol:"BTCUSDT",mode:"best",strategy:"mid_rsi",amount:150,risk:3,duration:"once",lossLimit:2,filter:false,manage:false};
const box=()=>({enabled:false,config:{...defaults},history:[],events:[],losses:[],locked:false,used:{},revision:0});
function settings(o,live,connected){
  const {symbol,mode,strategy,duration}=o;
  if(!["BTCUSDT","ETHUSDT","SOLUSDT","BNBUSDT"].includes(symbol) ||
     !["radar","best","fixed","pick","smart"].includes(mode)||!["once","three","1h","4h","24h","always"].includes(duration)||
     typeof strategy!=="string"||!/^\w{1,45}$/.test(strategy))throw Error("配置无效");
  if(live && (mode==="smart"||!["BTCUSDT","ETHUSDT"].includes(symbol)))throw Error("实盘禁止纯 AI 或未支持的标的");
  if((mode==="smart"||mode==="pick"||o.manage||o.filter)&&!connected)throw Error("请先配置 AI");
  const amount=Number(o.amount),risk=Number(o.risk);
  if(!(amount>=5&&amount<=(live?500:100000)&&risk>=.1&&risk<=Math.min(live?10:5000,amount*.1)))throw Error("名义金额或风险上限超出范围");
  const lossLimit=o.lossLimit??2;
  if(!Number.isInteger(lossLimit)||lossLimit<1||lossLimit>10)throw Error("连亏熔断请填 1–10 的整数");
  const review=!!o.review&&!live&&connected&&mode==="radar"&&!o.manage&&!o.filter;
  return {symbol,mode,strategy,duration,lossLimit,amount,risk,review,filter:!!o.filter,manage:!!o.manage};
}
function event(b,text){
  b.events.unshift({time:Date.now(),text}); b.events.length=Math.min(b.events.length,60);
}
function disable(b,msg){
  b.enabled=false;b.revision++;b.until=0;event(b,msg);
}
function active(b){
  return b.enabled&&!b.locked&&!b.fault&&(!b.until||Date.now()<b.until);
}
function arm(b,config){
  if(b.position||b.locked||b.fault||b.enabled)throw Error("请先处理未完仓位、熔断或运行中的任务");
  b.losses=b.losses.filter(t=>Date.now()-t<86400000);
  if(b.losses.length>=(config.lossLimit??2))throw Error("当前连亏已达到所选阈值，请等待窗口结束");
  b.remaining=config.duration==="three"?3:config.duration==="once"?1:null;
  b.config=config;b.note="";b.error=null;b.enabled=true;b.revision++;b.vote=null;b.advice=null;b.lastRequest=0;
  b.until=parseInt(config.duration)?Date.now()+parseInt(config.duration)*3600000:0;
  event(b,"已启动 "+config.symbol+" · "+config.duration);
}
function finish(b,receipt){
  if(!Number.isFinite(receipt.pnl))throw Error("损益异常");
  const now=Date.now(), p=b.position;
  b.history.unshift({symbol:p.symbol,strategy:p.strategy,dir:p.dir,entry:p.entry,opened:p.opened,time:now,...receipt});
  b.history.length=Math.min(500,b.history.length);
  b.total=(b.total||0)+receipt.pnl;b.count=(b.count||0)+1;b.wins=(b.wins||0)+(receipt.pnl>0?1:0);
  b.position=null;b.vote=null;b.lastRequest=0;b.revision++;
  b.losses=receipt.pnl<0?[...b.losses.filter(t=>now-t<86400000),now]:[];
  event(b,receipt.reason+" · "+receipt.pnl.toFixed(3)+" USDT");
  if(b.remaining>0)b.remaining--;
  if(b.losses.length>=(b.config.lossLimit??2)){b.locked=true;disable(b,"24 小时内连续 "+b.losses.length+" 单亏损，熔断等待手动解锁");}
  else if(b.config.duration==="three" && b.remaining===0)disable(b,"三单已结束");
  else if(b.config.duration==="once")disable(b,"单笔已结束");
}
function paperFill(p,raw,qty){
  const exit=raw*(1-p.dir*.0002);
  p.realized+=(exit-p.entry)*p.dir*qty-(p.entry+exit)*qty*.0005;
  p.qty=Math.max(0,p.qty-qty);
}
function paperExit(b,price,reason){
  const p=b.position;
  paperFill(p,price,p.qty);
  finish(b,{pnl:p.realized,reason});
}
function paperManage(b,m,range){
  const p=b.position,d=p.dir;
  const stop=d>0?range.low<=p.stop:range.high>=p.stop;
  const tp=d>0?range.high>=p.tp:range.low<=p.tp;
  if(stop)paperExit(b,d*(m.price-p.stop)<0?m.price:p.stop,"模拟止损");
  else if(tp)paperExit(b,p.tp,"模拟止盈");
}
function synthetic(m,dir){
  const risk=Math.max(m.price*.005,m.context.atr*1.5);
  if(risk>m.price*.04)throw Error("波动超出模拟安全范围");
  return {id:"AI",dir,sl:m.price-dir*risk,tp:m.price+dir*risk*2,risk,end:Math.floor(Date.now()/900000)*900000};
}
function paperOpen(b,m,q){
  const d=q.dir,entry=m.price*(1+d*.0002),risk=(entry-q.sl)*d;
  const qty=Math.min(b.config.amount/entry,b.config.risk/(risk+entry*.0015));
  if(!(qty>0&&risk>0&&(q.tp-entry)*d>risk))throw Error("模拟剩余空间不足");
  b.position={symbol:m.symbol,entry,dir:d,stop:q.sl,tp:q.tp,qty,initial:qty,realized:0,risk,
    strategy:q.id,opened:Date.now(),checked:Date.now()};
  event(b,"模拟开仓 "+q.id+" · "+entry.toFixed(2));
}
function permission(b,m,answer){
  const p=b.position;
  if(!p||!answer||!current(m)||Date.now()-answer.at>25000||answer.at<p.opened)return null;
  const act=answer.action,r=(m.price-p.entry)*p.dir/p.risk;
  if(act==="exit" && b.config.mode==="smart")return "exit";
  if(!b.config.manage&&b.config.mode!=="smart")return null;
  if(!["protect","half"].includes(act)||r<1||p.dir*(p.entry* (1+p.dir*.001)-p.stop)<=0 && act==="protect"||
     (act==="half"&&(p.half||r<1.2||p.step && p.qty<2*p.step))) { b.vote=null; return null; }
  if(b.vote?.act===act && answer.at-b.vote.at>=240000 && answer.at-b.vote.at<=720000){
    b.vote=null;return act;
  }
  b.vote={act,at:answer.at};return null;
}
function failSafe(b,msg){
  b.fault=msg;disable(b,"执行锁定 · "+msg);
}
function buildRunner({save,snapshot,ask,api,range}){
  return async function run(b,live){
    if(b.fault||b.locked)return;
    if(b.enabled && b.until && Date.now()>=b.until){disable(b,"授权已到期，停止新开仓");save();}
    if(!b.enabled&&!b.position)return;
    const rev=b.revision,c=b.config,p=b.position;
    const allowed=()=>active(b)&&rev===b.revision;
    if(live && c.mode==="smart")throw Error("实盘禁止纯 AI");
    if(live && p){
      const receipt=await api().reconcile(p);
      if(receipt){finish(b,receipt);save();return;}
    }
    if(p && live && !allowed())return;
    let m=await snapshot(c.symbol);
    if(!current(m))throw Error("行情过期");
    if(p && !live){
      const extremes=await range(p,m);
      if(b.position!==p)return;
      paperManage(b,m,extremes);p.checked=m.at;
      save(); if(!b.position)return;
    }
    if(!allowed())return;
    const smart=c.mode==="smart";
    const list=candidates(m,c);
    const picks=list.filter(q=>b.used[c.symbol+":"+q.id]!==q.end);
    if(!p&&!smart&&!picks.length){b.note="等待符合条件的新信号";return;}
    if(p&&!smart&&!c.manage)return;
    if(!p&&!smart&&m.context.hot){b.note="高波动，暂停开仓";return;}
    const needs=smart||p||c.filter||c.mode==="pick";
    let answer;
    if(needs){
      const cooldown=p||smart?300000:60000;
      if(Date.now()-(b.lastRequest||0)<cooldown)return;
      b.lastRequest=Date.now();
      try{
        answer=await ask(m,p?[]:picks,p,smart,(live?"live":"paper")+":"+c.symbol);
      }catch{
        b.note="AI 暂不可用，本地风控继续；跳过需要 AI 授权的动作";event(b,b.note);save();return;
      }
      if(!allowed()||b.position!==p)return;
      b.advice=answer;b.note=answer.reason;save();
      if(Date.now()-answer.at>25000)return;
      m=await snapshot(c.symbol,true);
      if(!allowed()||!current(m)||Date.now()-answer.at>25000)return;
    }
    if(p){
      if(!live){
        paperManage(b,m,{low:m.price,high:m.price});
        if(!b.position){save();return;}
      }else{
        const closed=await api().reconcile(p);
        if(closed){finish(b,closed);save();return;}
        if(!allowed())return;
      }
      const act=permission(b,m,answer);
      if(!act){save();return;}
      if(act==="exit"&&!live)paperExit(b,m.price,"AI 模拟退出");
      else if(live)await api().intervene(p,act,save);
      else{
        if(act==="half"){paperFill(p,m.price,p.qty/2);p.half=true;}
        p.stop=p.entry*(1+p.dir*.001);
      }
      event(b,"干预 "+act);save();return;
    }
    let q;
    if(smart){
      if(!["long","short"].includes(answer.action))return;
      q=synthetic(m,answer.action==="long"?1:-1);
    }else{
      if(needs && answer.action!=="allow"){for(const r of picks)b.used[c.symbol+":"+r.id]=r.end;save();return;}
      const choice=needs?picks.find(x=>x.id===answer.id):picks[0];
      q=candidates(m,c).find(x=>x.id===choice?.id && x.end===choice.end && x.dir===choice.dir);
      if(!q||!eligible(q,m.price))return;
    }
    const key=c.symbol+":"+q.id;
    if(!allowed()||b.used[key]===q.end)return;
    if(!smart&&m.context.hot){b.note="高波动，暂停开仓";return;}
    b.used[key]=q.end;b.vote=null;b.lastRequest=0;
    if(live){
      const order={symbol:m.symbol,strategy:q.id,dir:q.dir,stop:q.sl,tp:q.tp,risk:q.risk};
      const entered=await api().enter(order,q,c,()=>allowed()&&current(m),()=>{b.position=order;save()});
      if(entered){order.risk=Math.abs(order.entry-order.stop);event(b,"已核准交易所成交及双保护单");}
      else{b.position=null;event(b,"限价未成交，不追价");}
    }else paperOpen(b,m,q);
    save();
    if(!live&&c.review&&b.position&&allowed()){
      const opened=b.position;
      b.advice=null;
      b.note="策略已模拟成交，AI 正在复核";
      try{
        const advice=await ask(m,[],opened,false,"review:"+c.symbol);
        if(!allowed()||b.position!==opened)return;
        b.advice=advice;
        b.note="模拟成交后复核 · 仅供参考";
      }catch{
        if(!allowed()||b.position!==opened)return;
        b.note="AI 暂不可用，按本地策略继续模拟";
      }
      save();
    }
  };
}
module.exports={defaults,box,settings,active,arm,disable,finish,event,failSafe,buildRunner,permission,paperOpen,paperExit,synthetic};

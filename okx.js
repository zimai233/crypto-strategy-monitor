
// Public USDT perpetual data only. Never combine candle histories across venues.
const swapId=s=>s.replace(/USDT$/,"-USDT-SWAP");
// Stagger historical pages so simultaneous timeframes don't exhaust the burst quota.
let nextHistoryPage=0;
async function okxMarket(endpoint,params){
  for(let attempt=0;;attempt++){
    if(endpoint==="history-candles"){
      const wait=Math.max(0,nextHistoryPage-Date.now());
      nextHistoryPage=Date.now()+wait+260;
      if(wait) await new Promise(resolve=>setTimeout(resolve,wait));
    }
    try { return await okxPage(endpoint,params); }
    catch(error){
      if(error.message!=="429" || attempt>=2) throw error;
      await new Promise(resolve=>setTimeout(resolve,2500*(attempt+1)));
    }
  }
}
async function okxPage(endpoint,params){
  const response=await fetch("https://www.okx.com/api/v5/market/"+endpoint+"?"+new URLSearchParams(params),
    {cache:"no-store",signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw Error(String(response.status));
  const body=await response.json();
  if(body.code!=="0" || !body.data?.length) throw Error(body.code==="50011"?"429":"gap");
  return body.data;
}
async function swapCandles(symbol,interval,count,endTime,startTime){
  const bar={"1m":"1m","15m":"15m","1h":"1H","4h":"4H","1d":"1Dutc"}[interval];
  if(!bar) throw Error("interval");
  const rows=[];
  let cursor=endTime?endTime+1:0;
  while(rows.length<count){
    const limit=Math.min(count-rows.length,300);
    const params={instId:swapId(symbol),bar,limit};
    if(cursor) params.after=cursor;
    const batch=await okxMarket(cursor?"history-candles":"candles",params);
    for(const b of batch){
      if(cursor && +b[0]>=cursor) throw Error("gap");
      if(startTime && +b[0]<startTime) return rows.reverse();
      // OKX swap volCcy (index 6) is base currency, index 5 is contracts.
      rows.push([...b.slice(0,5),b[6]]);
      cursor=+b[0];
    }
    if(batch.length<limit) break;
  }
  return rows.reverse();
}
async function swapRequest(path){
  const [endpoint,query]=path.split("?");
  const p=new URLSearchParams(query), s=p.get("symbol")||p.get("pair"), instId=swapId(s);
  if(endpoint==="depth") return (await okxMarket("books",{instId,sz:50}))[0];
  if(endpoint==="ticker/24hr"){
    const [a]=await okxMarket("ticker",{instId});
    return {lastPrice:a.last,closeTime:+a.ts,highPrice:a.high24h,lowPrice:a.low24h,
            openPrice:a.open24h,volume:a.volCcy24h};
  }
  if(!["klines","continuousKlines"].includes(endpoint)) throw Error("unsupported");
  return swapCandles(s,p.get("interval"),+p.get("limit"),0,+p.get("startTime"));
}
function swapStream(){
  const ws=new WebSocket("wss://ws.okx.com:8443/ws/v5/public");
  ws.onopen=()=>ws.send(JSON.stringify({op:"subscribe",args:coins.map(s=>({channel:"tickers",instId:swapId(s)}))}));
  ws.onmessage=e=>{
    if(e.data==="pong") return;
    const a=JSON.parse(e.data).data?.[0];
    if(!a) return;
    const s=coins.find(s=>swapId(s)===a.instId), m=market[s];
    if(!m || !(+a.last>0) || !(Math.abs(Date.now()-a.ts)<20000) || +a.ts<=(m.at||0)) return;
    m.at=+a.ts;
    m.price=+a.last;
    m.rollingOpen=+a.open24h;
    m.day=[+a.high24h,+a.low24h,+a.volCcy24h];
    if(!m.paint || Date.now()-m.paint>=500){
      m.paint=Date.now();
      update(s);
    } else if(m.ready && current(m)){
      for(const a of Object.values(m.data)){
        const b=a.bars.at(-1);
        b.h=Math.max(b.h,m.price);
        b.l=Math.min(b.l,m.price);
      }
      for(const o of orders.filter(o=>o.sym===s)) checkTouches(o,m.price,m.price,Date.now());
    }
  };
  ws.onclose=()=>setTimeout(swapStream,15000);
}

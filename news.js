// Automatic translation runs on-device. External translation requires a link click.
const headlineCache = new Map();
const newsStorage = "pulse_news_local_zh_v2";
try {
  const entries = JSON.parse(localStorage.getItem(newsStorage) || "[]");
  for (const [key, value] of entries.slice(-120))
    if (typeof key==="string" && typeof value==="string") headlineCache.set(key,value);
} catch {}
const translationQueue = [];
const translating = new Set(), translationFailures = new Map();
let activeTranslations = 0;

function decodeHeadline(text) {
  return String(text || "").replace(/&(amp|quot|apos|lt|gt|nbsp|#39|#x27);/gi,(_,entity)=>
    ({amp:"&",quot:'"',apos:"'",lt:"<",gt:">",nbsp:" ","#39":"'","#x27":"'"}[entity.toLowerCase()]))
    .replace(/\s+/g," ").trim();
}
function chineseTitle(title) {
  if (/[\u4e00-\u9fff]/.test(title)) return title;
  if (headlineCache.has(title)) return headlineCache.get(title);
  if (translationFailures.get(title)>Date.now()) return false;
  if (!translating.has(title)) {
    translating.add(title);
    translationQueue.push(title);
    translateNext();
  }
  return null;
}
const languagePair={sourceLanguage:"en",targetLanguage:"zh"};
let localTranslator, translationState="checking";
async function translateHeadline(title) {
  if(!localTranslator){
    const state=await globalThis.Translator?.availability(languagePair);
    if(!localTranslator && state!=="available"){
      translationState=state==="downloadable" || state==="downloading" ? "enable":"unsupported";
      throw Error("Language pack unavailable");
    }
    localTranslator ??= Translator.create(languagePair);
  }
  const translator=await localTranslator;
  translationState="ready";
  return translator.translate(title);
}
async function enableTranslation(){
  if(translationState==="loading") return;
  translationState="loading";
  try {
    localTranslator=Translator.create(languagePair);
    renderModules();
    await localTranslator;
    translationFailures.clear();
    translationState="ready";
  } catch {
    localTranslator=undefined;
    translationState="retry";
  }
  renderModules();
}
if(typeof document!=="undefined") document.addEventListener("click",e=>{
  if(e.target.closest("#enableTranslation")) enableTranslation();
});
function translationControl(){
  if(!zh) return "";
  if(translationState==="loading") return "<small>正在准备中英翻译语言包…</small>";
  if(translationState==="enable" || translationState==="retry")
    return '<button type="button" class="outline" id="enableTranslation">'+
      (translationState==="retry"?"重试本机翻译":"启用免费本机翻译 · 首次需下载语言包")+'</button>';
  if(translationState==="unsupported") return "<small>本机翻译不可用，可点击标题下的 Google 翻译。</small>";
  return "";
}
async function translateNext() {
  if (activeTranslations>=2 || !translationQueue.length) return;
  const title=translationQueue.shift();
  activeTranslations++;
  try {
    if (!zh) return;
    const text=decodeHeadline(await translateHeadline(title));
    if (!/[\u4e00-\u9fff]/.test(text) || text.length>600)
      throw Error("Translation unavailable");
    headlineCache.set(title,text);
    if (headlineCache.size>120) headlineCache.delete(headlineCache.keys().next().value);
    translationFailures.delete(title);
    try { localStorage.setItem(newsStorage,JSON.stringify([...headlineCache])); } catch {}
  } catch {
    if(translationState==="checking" || translationState==="ready"){
      localTranslator=undefined;
      translationState="retry";
    }
    translationFailures.set(title,Date.now()+300000);
  } finally {
    translating.delete(title);
    activeTranslations--;
    translateNext();
    if (zh && page==="home" && !document.hidden) queueMicrotask(renderModules);
  }
}

// Headline-only reading notes. No score, trading signal or article-body inference.
function newsReading(title) {
  const asset=/\b(ethereum|ether|eth)\b/i.test(title) ? "ETH" :
    /\b(bitcoin|btc)\b/i.test(title) ? "BTC" : "";
  const note=(cn,en,a,b)=>({topic:t(cn,en),text:t(a,b),asset});
  if (/\b(etfs?|exchange.traded funds?)\b/i.test(title)) {
    if (/\b(outflows?|withdrawals?|redemptions?)\b/i.test(title))
      return note("ETF 资金流出","ETF outflows","赎回可能削弱现货需求。先看全市场净流量，单只基金流出也可能是投资者换仓。","Redemptions can weaken spot demand. Check total net flows, since investors may simply be switching funds.");
    if (/\b(inflows?|deposits?)\b/i.test(title))
      return note("ETF 资金流入","ETF inflows","新增资金可能支撑现货需求。对照过去几天的净流入，判断资金是否持续进入。","New capital may support spot demand. Compare several days of net flows to check persistence.");
    return note("基金动态","Funds","区分提交申请、获批和正式交易。只有开始交易后，才有实际资金流量可供观察。","Separate filing, approval and trading. Actual fund flows can only be observed after launch.");
  }
  if (/\b(hack\w*|exploit\w*|stolen|breach|drain\w*)\b/i.test(title))
    return note("安全事件","Security","先核对受影响的平台、资产和提现状态。单个平台的损失未必会扩散至整个市场。","Check the affected venue, assets and withdrawal status before assuming broader contagion.");
  if (/\b(liquidat\w*|squeeze|leverage|open interest|funding rates?)\b/i.test(title))
    return note("杠杆与清算","Leverage","强平可能放大短时波动。对照未平仓量和现货成交量，区分杠杆出清与新增买卖盘。","Forced exits can amplify price swings. Compare open interest with spot volume to distinguish deleveraging from new demand.");
  if (/\b(fed|fomc|powell|boj|bank of japan|central bank|interest rates?|rate cuts?|rate hikes?|inflation|cpi|pce)\b/i.test(title))
    return note("宏观与利率","Macro","先区分市场预期和公布结果。若利率或通胀高于预期，可关注美元、债券收益率与加密资产是否同步反应。","Separate forecasts from releases. If rates or inflation surprise to the upside, compare the reaction in the dollar, bond yields and crypto.");
  if (/\b(sec|cftc|court|lawsuit|regulat\w*|bans?|banned|banning|violations?|fines?|settle\w*)\b/i.test(title))
    return note("监管动态","Regulation","核对涉及的地区、机构和生效时间。个案和解与行业新规对交易渠道的影响不同。","Check jurisdiction, affected firms and effective dates. A settlement and an industry-wide rule can affect access very differently.");
  if (/\b(stablecoins?|usdt|usdc|reserves?|depeg\w*)\b/i.test(title))
    return note("稳定币","Stablecoins","关注储备资产和赎回渠道的实际变化。新产品计划本身不能说明已有资金进入市场。","Look for actual changes to reserves and redemption access. Product plans alone do not show capital entering the market.");
  if (/\b(upgrade\w*|quantum|developers?|forks?|protocol|staking|validators?|propos\w*)\b/i.test(title))
    return note("网络进展","Network","先看进展处于提案、测试还是正式上线阶段，再核对安全性、费用或使用量有无变化。","Check whether this is a proposal, test or deployment, then look for changes in security, fees or usage.");
  if (/\b(slips?|falls?|drops?|surge\w*|rall\w*|soar\w*|gains?|losses|slides?|crash\w*|plunge\w*|highs?|lows?)\b/i.test(title))
    return note("价格异动","Price action","快讯报价可能已经变化。对照当前价格、成交量与收盘位置，判断这次波动有没有延续。","The quoted price may have changed. Compare it with current price, volume and the candle close to assess follow-through.");
  if (/\b(year|week|month|summary|recap|review)\b/i.test(title))
    return note("市场回顾","Market review","回顾类报道描述过去的表现。先核对统计区间，再与近期走势对照。","A review describes past performance. Check its time window before comparing it with the current trend.");
  return note("市场观察","Market watch","仅凭标题还看不出对供需的影响。可查看原文中的时间、涉及资产和实际规模。","The headline alone does not establish a supply or demand impact. Check timing, affected assets and scale in the source.");
}
function newsCard(a) {
  const title=decodeHeadline(a.title);
  const {topic,text,asset}=newsReading(title);
  const localized=zh ? chineseTitle(title) : title;
  const fallback=(asset?asset+" · ":"")+topic+(localized===null?"（翻译中）":"（暂无译文）");
  const date=Number.isFinite(a.at) ? new Date(a.at).toLocaleString(zh?"zh-CN":"en-GB",
    {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}):"";
  let link="";
  try {
    const url=new URL(a.url);
    if(url.protocol==="https:") link='<a href="'+esc(url.href)+'" target="_blank" rel="noopener noreferrer">'+t("英文原文","Source")+' ↗</a>';
  } catch {}
  if(zh && localized===false) link='<a href="https://translate.google.com/?sl=en&amp;tl=zh-CN&amp;op=translate&amp;text='+encodeURIComponent(title)+'" target="_blank" rel="noopener noreferrer">Google 翻译 ↗</a>'+link;
  return '<article class="brief"><div class="briefMeta"><span>'+esc((asset?asset+" · ":"")+topic)+'</span><small>'+esc(date)+'</small></div>'+
    '<h4>'+esc(localized || fallback)+'</h4><p><b>'+t("解读","Context")+'</b> '+esc(text)+'</p>'+
    '<div class="briefMeta"><small>'+esc(a.source)+(zh && localized && localized!==title?" · 机翻":"")+'</small>'+link+'</div></article>';
}
function newsBlock() {
  const items=headlines();
  const events=marketFeed("events","https://gamma-api.polymarket.com/events?active=true&closed=false&limit=20&order=volume24hr&ascending=false");
  const macro=Array.isArray(events)?events.filter(e=>/nasdaq|s&p|fed decision|equities/i.test(e.title)).slice(0,2):[];
  const cards=[...(items||[]),...macro.map(e=>({title:e.title,source:"Polymarket · "+t("预测市场","Prediction market"),url:e.slug?"https://polymarket.com/event/"+encodeURIComponent(e.slug):""}))];
  return '<div class="details newsList">'+translationControl()+cards.map(newsCard).join("")+
    (items?.length?"":'<small>'+ (items===null?t("加载中…","Loading…"):t("快讯源不可用","News unavailable"))+'</small>')+
    '<small>'+t("每分钟检查更新，来源可能延迟。自动翻译在本机运行。点击 Google 翻译会发送该条公开标题。解读按标题关键词生成，未核实全文。","Checked every minute. Sources may lag. Context uses headline keywords only. Full articles were not reviewed.")+'</small></div>';
}

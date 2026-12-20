const test=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm");
const src=require("node:fs").readFileSync("app.js","utf8");
const ctx={t:a=>a};
vm.runInNewContext(src.slice(src.indexOf("function minuteBias"),src.indexOf("function decision("))+src.slice(src.indexOf("function entrySide"),src.indexOf("function refreshEntry")),ctx);
for(const dir of [1,-1]){
  test("10m direction needs 3m agreement "+dir,()=>{
    const bars=Array.from({length:10},(_,i)=>({o:100,c:100+dir*i}));
    assert.equal(ctx.minuteBias(bars).dir,dir);
    bars[7].o=100+dir*11;
    assert.equal(ctx.minuteBias(bars).dir,0);
  });
  test("intrabar needs two closes, rejects chased and lost level "+dir,()=>{
    const q={dir,end:0,risk:1};
    const bars=[{t:0,l:99.9,h:100.1,c:100+.1*dir},{t:60000,c:100+.2*dir}];
    const check=p=>ctx.retestWindow(q,bars,p,100);
    assert.ok(check(100+.2*dir));
    assert.ok(!check(100-.1*dir)&&!check(100+.4*dir));
    bars[0].c=100;
    assert.ok(!check(100+.2*dir));
    assert.equal(ctx.watchHeadline(q,true,false,{},false),dir>0?"现在可做多":"现在可做空");
    assert.equal(ctx.watchHeadline(q,false,false,null,false),dir>0?"等待做多机会":"等待做空机会");
    assert.match(ctx.watchHeadline({...q,signal:true},false,false,null,false),/机会已过/);
  });
}

test("rolling windows measure their own start and do not invent missing history",()=>{
  const bars=Array.from({length:240},(_,i)=>({o:100+i,c:101+i}));
  for(const n of [5,10,15,60,240]){
    const result=ctx.minuteBias(bars,n);
    assert.equal(result.dir,1);
    assert.equal(result.change,100*(340/(340-n)-1));
    assert.equal(ctx.minuteBias(bars.slice(0,n-1),n),null);
  }
  bars.at(-1).c=330;
  assert.equal(ctx.minuteBias(bars,5).dir,-1);
  assert.equal(ctx.minuteBias(bars,240).dir,1);
});


"use strict";
// Both the confirmation dialog and the executor use the same budget calculations.
function tradingBudget(margin,lev,live,loss){
  const maxTotalMargin=Number(margin),maxLeverage=Number(lev);
  if(!Number.isFinite(maxTotalMargin)||maxTotalMargin<1||maxTotalMargin>(live?500:500000))
    throw Error("请输入 1–"+(live?500:500000)+" USDT 的可用保证金");
  if(!Number.isInteger(maxLeverage)||maxLeverage<1||maxLeverage>(live?3:50))
    throw Error(live?"实盘杠杆限 1–3 倍":"模拟杠杆限 1–50 倍");
  const maxTotalNotional=Math.min(live?500:1000000,maxTotalMargin*maxLeverage);
  if(maxTotalNotional<5)throw Error("金额与杠杆过低，无法满足最低开仓条件");
  const amount=Math.min(live?500:100000,maxTotalNotional);
  const lossBudget=loss===undefined?Math.max(.1,Math.round(maxTotalMargin*5)/100):Number(loss);
  if(!(lossBudget>=.1&&lossBudget<=maxTotalMargin))throw Error("累计亏损暂停额度须在 0.1 USDT 与保证金之间");
  const risk=Math.min(lossBudget,Math.max(.1,Math.min(live?10:5000,amount*.01)));
  return {simpleBudget:true,amount,risk,lossBudget,maxTotalMargin,maxTotalNotional,maxLeverage};
}
if(typeof module!=="undefined")module.exports={tradingBudget};

/* 搜尋吞吐量基準。AI 棋力直接受每秒迭代數影響，所以這個數字要盯。 */
const fs=require('fs'),vm=require('vm');
const src=fs.readFileSync('big-two.html','utf8').match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx={Math,Date,Object,Infinity,console};vm.createContext(ctx);vm.runInContext(src,ctx);
const {dealAll,finderOfClubThree,ismctsDecide,GameState,playout,genMoves,heuristicMove,classify,cardName}=ctx;

function bench(label,fn,ms){
  const t0=Date.now();let n=0;
  while(Date.now()-t0<ms){fn();n++;}
  const el=(Date.now()-t0)/1000;
  console.log(`  ${label.padEnd(28)} ${(n/el).toFixed(0).padStart(9)} 次/秒`);
  return n/el;
}
console.log('\n熱點函式吞吐量');
const hands=dealAll();
bench('genMoves(13張, 自由領牌)',()=>genMoves(hands[0],null),600);
const tbl=classify([hands[1][0]]);
bench('genMoves(13張, 單張檯面)',()=>genMoves(hands[0],tbl),600);
bench('完整 playout(到終局)',()=>{
  const st=new GameState(dealAll(),0,null,0,0);playout(st,200);
},900);

console.log('\nISMCTS 每秒迭代數（決定棋力的關鍵數字）');
for(const [name,prof] of [
  ['強 AI (1000ms)',{timeBudgetMs:1000,iterationCap:1e9,useBeliefWeighting:true,poolSize:48,c:0.7,maxPlies:90}],
  ['中 AI (1000ms)',{timeBudgetMs:1000,iterationCap:2500,useBeliefWeighting:false,poolSize:12,c:1.2,maxPlies:90}],
]){
  const hs=dealAll(),seat=finderOfClubThree(hs);
  const obs={seat,myHand:hs[seat].slice(),handSizes:hs.map(h=>h.length),played:[],
             passHistory:[],table:null,tableOwner:seat,turn:seat,consecutivePasses:0};
  const t0=Date.now();const r=ismctsDecide(obs,prof);const el=(Date.now()-t0)/1000;
  console.log(`  ${name.padEnd(28)} ${String(r.iters).padStart(9)} 迭代 / ${el.toFixed(2)}s  → ${(r.iters/el).toFixed(0)}/秒`);
}

/* 信念取樣的代價：同一批局面，開/關讀牌各能跑幾次迭代。
   勝率已經顯示它沒好處，這裡要回答「為什麼」—— 如果它吃掉了可觀的迭代數，
   那它不只沒幫忙，還在用搜尋深度換一個量不到的東西。            */
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync('big-two.html', 'utf8')
  .match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx = { Math, Date, Object, Infinity, console };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { GameState, dealAll, finderOfClubThree, ismctsDecide,
        heuristicMove, genMoves, buildWorldPool } = ctx;

const MS = Number(process.argv[2] || 150);
const N  = Number(process.argv[3] || 24);

/* 造出「打到中局、已經累積一些 pass 紀錄」的局面 —— 讀牌的成本在這種局面最高 */
function midGamePosition(targetPasses) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const hands = dealAll();
    const st = new GameState(hands.map(h => h.slice()), finderOfClubThree(hands), null, null, 0);
    const played = [], passHistory = [];
    let plies = 0;
    while (!st.isTerminal() && plies < 400) {
      const seat = st.turn;
      const mv = heuristicMove(st);
      if (mv) played.push(...mv.cards); else passHistory.push({ seat, table: st.table });
      st.play(mv);
      plies++;
      if (passHistory.length >= targetPasses && !st.isTerminal() &&
          genMoves(st.hands[st.turn], st.table).length > 3) {
        return {
          seat: st.turn, myHand: st.hands[st.turn].slice(), handSizes: st.remaining(),
          played: played.slice(), passHistory: passHistory.slice(),
          table: st.table, tableOwner: st.tableOwner, turn: st.turn,
          consecutivePasses: st.consecutivePasses, mustInclude: null
        };
      }
    }
  }
  return null;
}

const base = { timeBudgetMs: MS, iterationCap: 1e9, poolSize: 48, c: 0.7, maxPlies: 90 };
const ON  = Object.assign({}, base, { useBeliefWeighting: true  });
const OFF = Object.assign({}, base, { useBeliefWeighting: false });

const positions = [];
for (let i = 0; i < N; i++) {
  const p = midGamePosition(6 + (i % 5));
  if (p) positions.push(p);
}
console.log('\n' + positions.length + ' 個中局局面，每手思考 ' + MS +
            'ms，平均 ' + (positions.reduce((s, p) => s + p.passHistory.length, 0) /
            positions.length).toFixed(1) + ' 筆 pass 紀錄\n');

/* 建世界池本身花多久 */
function poolCost(prof) {
  let t = 0;
  for (const p of positions) {
    const t0 = process.hrtime.bigint();
    buildWorldPool(p, prof);
    t += Number(process.hrtime.bigint() - t0) / 1e6;
  }
  return t / positions.length;
}
console.log('  建世界池（poolSize 48）');
console.log('    關讀牌      ' + poolCost(OFF).toFixed(2).padStart(7) + ' ms');
console.log('    開讀牌      ' + poolCost(ON).toFixed(2).padStart(7) + ' ms');

/* 同樣的時間預算下各能跑幾次迭代 */
// 交錯測量並輪換先後順序：deadline 是在建完世界池之後才起算的，
// 所以開讀牌理論上不該少跑迭代。若量到差距，先排除 JIT 暖機與執行順序的假象。
function iterCountsInterleaved() {
  let on = 0, off = 0;
  positions.forEach((p, i) => {
    if (i % 2 === 0) { off += ismctsDecide(p, OFF).iters; on += ismctsDecide(p, ON).iters; }
    else             { on  += ismctsDecide(p, ON).iters;  off += ismctsDecide(p, OFF).iters; }
  });
  return { on: on / positions.length, off: off / positions.length };
}
ismctsDecide(positions[0], ON); ismctsDecide(positions[0], OFF);   // 暖機，不計入
const r1 = iterCountsInterleaved(), r2 = iterCountsInterleaved();
const onIters  = (r1.on  + r2.on)  / 2;
const offIters = (r1.off + r2.off) / 2;
console.log('');
console.log('  （交錯測量兩輪：關 ' + r1.off.toFixed(0) + '/' + r2.off.toFixed(0) +
            '，開 ' + r1.on.toFixed(0) + '/' + r2.on.toFixed(0) + '）');
console.log('\n  ' + MS + 'ms 內的平均迭代數');
console.log('    關讀牌      ' + offIters.toFixed(0).padStart(7));
console.log('    開讀牌      ' + onIters.toFixed(0).padStart(7) +
            '   （少了 ' + (100 * (1 - onIters / offIters)).toFixed(1) + '%）');

/* 世界池的多樣性：取 argmin 會讓世界趨同，而 ISMCTS 要的是多樣的 determinization */
function diversity(prof) {
  let uniq = 0, total = 0;
  for (const p of positions) {
    const pool = buildWorldPool(p, prof);
    const keys = new Set(pool.map(w => w.hands.map(h => h.join('.')).join('|')));
    uniq += keys.size; total += pool.length;
  }
  return uniq / total;
}
console.log('\n  世界池多樣性（相異世界 / 池大小，1.00 = 全部不同）');
console.log('    關讀牌      ' + diversity(OFF).toFixed(3).padStart(7));
console.log('    開讀牌      ' + diversity(ON).toFixed(3).padStart(7));
console.log('');

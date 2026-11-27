/* 對戰擂台：用實際勝率驗證 AI 強度，而不是只看每秒迭代數。
   吞吐量高不代表打得好 —— 這個檔案是「最棒的演算法」這句話的證據。

   跑法：
     node arena.js            預設對照組（約 2 分鐘）
     node arena.js 40 150     40 局、每手 150ms
*/
const fs = require('fs'), vm = require('vm');
const src = fs.readFileSync('big-two.html', 'utf8')
  .match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const ctx = { Math, Date, Object, Infinity, console };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { CT_NAME, classify, genMoves, GameState, dealAll, finderOfClubThree,
        ismctsDecide, heuristicMove, payoffs, moveKey, cardName, PROFILES } = ctx;

const GAMES = Number(process.argv[2] || 24);
const MS    = Number(process.argv[3] || 150);
const ONLY  = process.argv[4] || '';          // 只跑標籤含這段文字的對照組

/* ---------- 對手類型 ---------- */
// 純隨機：合法走步裡亂挑（含 PASS）。最低標準線。
const randomPlayer = () => (st, legal) => {
  const opts = st.table ? legal.concat([null]) : legal;
  return opts.length ? opts[(Math.random() * opts.length) | 0] : null;
};
// 貪婪啟發式：就是 playout 用的那套策略。一個像樣的「會玩」基準線。
const greedyPlayer = () => (st) => heuristicMove(st);
// ISMCTS
const ismctsPlayer = (prof) => (st, legal, obs) => {
  const r = ismctsDecide(obs, prof);
  if (!r.cards) return null;
  const c = classify(r.cards);
  return legal.some(m => moveKey(m) === moveKey(c)) ? c : null;
};

const prof = (over) => Object.assign(
  { timeBudgetMs: MS, iterationCap: 1e9, useBeliefWeighting: true,
    poolSize: 32, c: 0.7, maxPlies: 90 }, over);

/* ---------- 跑一局 ---------- */
function runGame(players) {
  const hands = dealAll();
  const st = new GameState(hands.map(h => h.slice()), finderOfClubThree(hands), null, null, 0);
  const played = [], passHistory = [];
  let first = true, plies = 0;

  while (!st.isTerminal() && plies < 1200) {
    const seat = st.turn;
    let legal = st.legalMoves();
    if (first) legal = legal.filter(m => m.cards.includes(0));   // 第一手必須含梅花3

    let move;
    if (!legal.length) move = null;
    else {
      const obs = {
        seat, myHand: st.hands[seat].slice(), handSizes: st.remaining(),
        played: played.slice(), passHistory: passHistory.slice(),
        table: st.table, tableOwner: st.tableOwner, turn: seat,
        consecutivePasses: st.consecutivePasses
      };
      move = players[seat](st, legal, obs);
      // 首手的梅花3 限制優先於任何 AI 的選擇
      if (first && (!move || !move.cards.includes(0))) move = legal[0];
      if (move && !legal.some(m => moveKey(m) === moveKey(move))) {
        throw new Error('座位 ' + seat + ' 選了不合法的走步');
      }
    }
    if (move) played.push(...move.cards); else passHistory.push({ seat, table: st.table });
    st.play(move);
    first = false; plies++;
  }
  return { winner: st.winner, rem: st.remaining(), pay: payoffs(st.remaining()),
           plies, stalled: !st.isTerminal() };
}

/* ---------- 一組對照：受測者 vs 三個對手，座位輪轉消除位置偏差 ---------- */
function match(label, subject, opponent, games) {
  if (ONLY && label.indexOf(ONLY) < 0) return null;
  const stat = { wins: 0, pay: 0, rem: 0, plies: 0, games: 0, oppWins: 0, stalled: 0 };
  const t0 = Date.now();
  for (let g = 0; g < games; g++) {
    const seat = g % 4;                               // 受測者輪流坐四個位置
    const players = [0, 1, 2, 3].map(s => s === seat ? subject : opponent);
    const r = runGame(players);
    stat.games++;
    if (r.stalled) stat.stalled++;
    if (r.winner === seat) stat.wins++; else stat.oppWins++;
    stat.pay += r.pay[seat];
    stat.rem += r.rem[seat];
    stat.plies += r.plies;
    if (process.stdout.isTTY)
      process.stdout.write('\r  ' + label + '  ' + (g + 1) + '/' + games +
        '   勝 ' + stat.wins + '  均分 ' + (stat.pay / stat.games).toFixed(1) + '    ');
  }
  const el = ((Date.now() - t0) / 1000).toFixed(0);
  const wr = (100 * stat.wins / stat.games).toFixed(1);
  const base = (100 / 4).toFixed(1);
  if (process.stdout.isTTY) process.stdout.write('\r' + ' '.repeat(72) + '\r');
  // 勝率的標準誤：n 局、真實勝率 p 時為 sqrt(p(1-p)/n)。樣本太小就不要下結論。
  const se = (100 * Math.sqrt(0.25 * 0.75 / stat.games)).toFixed(1);
  console.log('  ' + label.padEnd(30) +
    '勝率 ' + (wr + '%').padStart(7) + ' (隨機期望 ' + base + '%)' +
    '   均分 ' + (stat.pay / stat.games).toFixed(1).padStart(7) +
    '   均剩牌 ' + (stat.rem / stat.games).toFixed(1).padStart(5) +
    '   ±' + se + '   ' + el + 's' + (stat.stalled ? '   未完成 ' + stat.stalled + ' 局' : ''));
  return stat;
}

console.log('\n每手思考 ' + MS + 'ms，每組 ' + GAMES + ' 局，受測者輪坐四個座位。');
console.log('勝率基準線 25%（四人遊戲）；均分是零和計分，> 0 表示長期贏錢。\n');

/* 出貨的三個難度檔：直接餵 PROFILES，不覆寫各自的 timeBudgetMs，
   因為三檔的差別正是「搜尋預算」—— 統一成同一個時間就量不出中與強的差距。
   這一組回答的是「玩家選了弱/中/強，實際強度真的有階梯嗎」。 */
console.log('');
console.log('── 出貨的三個難度檔（直接用 PROFILES）');
[['weak','弱'],['medium','中'],['strong','強']].forEach(function(e){
  match(e[1] + '檔（出貨設定）vs 三個貪婪', ismctsPlayer(PROFILES[e[0]]), greedyPlayer(), GAMES);
});

console.log('── 基準線校正：對手實力階梯是否成立');
match('隨機 vs 三個隨機', randomPlayer(), randomPlayer(), GAMES);
match('貪婪 vs 三個隨機', greedyPlayer(), randomPlayer(), GAMES);
match('隨機 vs 三個貪婪', randomPlayer(), greedyPlayer(), GAMES);

console.log('\n── ISMCTS 是否真的比啟發式強');
match('中 AI vs 三個貪婪', ismctsPlayer(prof({ iterationCap: 2500, useBeliefWeighting: false, poolSize: 12, c: 1.2 })), greedyPlayer(), GAMES);
match('強 AI vs 三個貪婪', ismctsPlayer(prof({ poolSize: 48 })), greedyPlayer(), GAMES);

// 與「強 AI vs 三個貪婪」成對：同一批貪婪對手，唯一差別是讀牌開關。
// 這是「要不要出貨就關掉信念取樣」的決定依據。
match('強 AI（關讀牌）vs 三個貪婪',
      ismctsPlayer(prof({ poolSize: 48, useBeliefWeighting: false })), greedyPlayer(), GAMES);

console.log('\n── 強弱分檔是否真的有差（遊戲裡就是這個組合）');
// 上一版這裡另外寫了一份 iterationCap: 2500，是舊的中檔數字，
// 與 2026-11-27 重設過的 PROFILES.medium (800) 不一致。
// 當時量到的 22.5% 測的是舊設定，不是現在的三檔設計。
match('強 AI vs 三個中 AI', ismctsPlayer(PROFILES.strong), ismctsPlayer(PROFILES.medium), GAMES);
match('中 AI vs 三個弱 AI', ismctsPlayer(PROFILES.medium), ismctsPlayer(PROFILES.weak), GAMES);

console.log('\n── 信念取樣（讀 pass 紀錄）值不值得');
match('強 AI（開讀牌）vs 三個關讀牌', ismctsPlayer(prof({ poolSize: 48, useBeliefWeighting: true })),
      ismctsPlayer(prof({ poolSize: 48, useBeliefWeighting: false })), GAMES);
console.log('');

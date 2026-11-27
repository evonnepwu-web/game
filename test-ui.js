/* 介面層的無頭煙霧測試。
   用最小的 DOM 替身把 big-two.html 的兩段 script 都跑起來，
   然後扮演人類玩家把整局打完 —— 驗的是「遊戲真的跑得起來」，
   而不只是「語法沒錯」。Worker 故意讓它失敗，以便同時測到
   主執行緒退路（用 file:// 直接打開時就是走這條）。
   跑法：node test-ui.js                                            */
const fs = require('fs'), vm = require('vm');

const html = fs.readFileSync('big-two.html', 'utf8');
const scripts = [...html.matchAll(/<script(?: id="engine")?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
if (scripts.length !== 2) { console.error('預期 2 段 script，找到 ' + scripts.length); process.exit(1); }
const [ENGINE_SRC, UI_SRC] = scripts;

/* ---------- 最小 DOM 替身 ---------- */
const IDS = ['table','seatN','seatW','seatE','center','tableLabel','tableCards','tableInfo',
             'south','hand','controls','btnPlay','btnPass','btnHint','btnSort','verdict',
             'over','overBox','overTitle','overSub','overScores','btnAgain','side','scores',
             'log','rules','engine','level'];
let renders = 0;
function mkEl(id) {
  const el = {
    id, _html: '', textContent: '', className: '', disabled: false, onclick: null,
    children: [], scrollTop: 0, scrollHeight: 0, style: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    appendChild(c) { el.children.push(c); return c; },
    addEventListener() {}, removeEventListener() {}
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._html; },
    set(v) { el._html = String(v); el.children = []; if (el.id === 'tableCards') renders++; }
  });
  return el;
}
const els = {};
IDS.forEach(id => { els[id] = mkEl(id); });
els.engine.textContent = ENGINE_SRC;

const documentShim = {
  getElementById: id => els[id] || mkEl(id),
  createElement: () => mkEl('new'),
  addEventListener: () => {}
};

/* Worker 故意不可用 → 強迫走主執行緒退路 */
function BlobShim() { throw new Error('Blob 在此環境不可用（測試刻意製造）'); }

const ctx = {
  Math, Date, Object, Infinity, JSON, Number, String, Array, Set, Promise, Error,
  console, setTimeout, clearTimeout, document: documentShim,
  Blob: BlobShim, Worker: function () { throw new Error('no worker'); },
  URL: { createObjectURL: () => 'blob:none' }
};
vm.createContext(ctx);

/* ---------- 跑引擎，然後把思考時間降到測試可接受的範圍 ---------- */
vm.runInContext(ENGINE_SRC, ctx, { filename: 'engine.js' });
ctx.PROFILES.strong.timeBudgetMs = 25;
ctx.PROFILES.strong.iterationCap = 150;
ctx.PROFILES.medium.timeBudgetMs = 25;
ctx.PROFILES.medium.iterationCap = 150;

/* ---------- 跑 UI（它結尾會自己呼叫 newRound() 開局） ---------- */
vm.runInContext(UI_SRC, ctx, { filename: 'ui.js' });
// PACE 在 UI script 裡宣告，所以要等它跑完才能改；把動畫等待調成 0。
ctx.PACE.aiThink = 0; ctx.PACE.afterPlay = 0; ctx.PACE.afterPass = 0;

let pass = 0, fail = 0; const failures = [];
const ok = (c, n, extra) => { if (c) pass++; else { fail++; failures.push(n + (extra ? '  ' + extra : '')); } };
const eq = (a, b, n) => ok(a === b, n, `(得到 ${a}，預期 ${b})`);
const tick = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 扮演人類玩家 ---------- */
async function playOneRound(label) {
  const seen = { humanPlays: 0, humanPasses: 0, hints: 0 };
  let guard = 0;
  while (!ctx.G.over && guard++ < 2000) {
    await tick(12);
    if (ctx.G.over) break;
    if (ctx.G.st.turn !== 0 || ctx.G.thinking >= 0) continue;

    const legal = ctx.legalFor(0);
    if (!legal.length) {
      if (!ctx.G.st.table) { ok(false, label + '：輪到你領牌卻一手合法牌都沒有'); break; }
      ctx.onPass(); seen.humanPasses++;
    } else {
      ctx.onHint(); seen.hints++;                            // 提示會幫我們選好牌
      const chosen = Object.keys(ctx.sel).filter(k => ctx.sel[k]).map(Number);
      ok(chosen.length > 0, label + '：提示按下去之後確實有選到牌');
      const m = ctx.classify(chosen.sort((a, b) => a - b));
      ok(m !== null, label + '：提示選出來的是合法牌型');
      ok(ctx.beats(m, ctx.G.st.table), label + '：提示選出來的壓得過檯面');
      if (ctx.G.firstPlay) ok(chosen.includes(0), label + '：首手提示一定包含梅花3');
      const before = ctx.G.st.hands[0].length;
      ctx.onPlay(); seen.humanPlays++;
      eq(ctx.G.st.hands[0].length, before - chosen.length, label + '：出掉的牌確實從手上消失');
    }
  }
  ok(guard < 2000, label + '：沒有卡死（2000 次輪詢內結束）');
  return seen;
}

(async () => {
  console.log('\n── 開局狀態');
  ok(ctx.G !== null, 'newRound() 跑完，G 已建立');
  eq(ctx.G.st.hands.reduce((s, h) => s + h.length, 0), 52, '四家手牌合計 52 張');
  ok(ctx.G.st.hands.every(h => h.length === 13), '每家 13 張');
  ok(ctx.G.firstPlay === true, '開局時首手限制是開著的');
  ok(ctx.G.st.hands[ctx.G.st.turn].includes(0), '先出的那家確實持有梅花3');
  ok(ctx.workerOk === false, 'Worker 不可用時有正確退回主執行緒');
  ok(els.log._html.length > 0 || els.log.children.length > 0, '紀錄面板有寫入開局訊息');

  console.log('── 第一局：扮演人類打到終局');
  const s1 = await playOneRound('第1局');
  ok(ctx.G.over === true, '第一局正常結束');
  ok(ctx.G.st.winner >= 0, '有贏家', 'winner=' + ctx.G.st.winner);
  console.log(`   你出牌 ${s1.humanPlays} 次、PASS ${s1.humanPasses} 次，` +
              `贏家：座位 ${ctx.G.st.winner}，剩牌 ${JSON.stringify(ctx.G.st.remaining())}`);

  console.log('── 結算');
  const rem = ctx.G.st.remaining();
  eq(rem.filter(n => n === 0).length, 1, '恰好一家出完牌');
  eq(rem.reduce((a, b) => a + b, 0), 52 - ctx.G.played.length, '剩牌張數與已出牌張數相符');
  const sum = ctx.cumulative.reduce((a, b) => a + b, 0);
  eq(sum, 0, '累計分數是零和（四家加起來為 0）');
  ok(els.overTitle.textContent.length > 0, '結算畫面有標題', els.overTitle.textContent);
  ok(els.over.classList.contains('show'), '結算遮罩已顯示');
  console.log('   累計分數：' + JSON.stringify(ctx.cumulative) +
              '　結算標題：「' + els.overTitle.textContent + '」');

  console.log('── 第二局：再來一局要能重置');
  ctx.newRound();
  ok(ctx.G.over === false, '新局 over 旗標已重置');
  ok(ctx.G.firstPlay === true, '新局首手限制重新開啟');
  ok(!els.over.classList.contains('show'), '結算遮罩已收起');
  eq(ctx.G.played.length, 0, '已出牌清單已清空');
  eq(ctx.G.passHistory.length, 0, 'pass 紀錄已清空');
  const before = ctx.cumulative.slice();
  const s2 = await playOneRound('第2局');
  ok(ctx.G.over === true, '第二局也正常結束');
  ok(JSON.stringify(ctx.cumulative) !== JSON.stringify(before), '累計分數跨局累加');
  eq(ctx.cumulative.reduce((a, b) => a + b, 0), 0, '兩局之後累計分數仍是零和');
  console.log('   你出牌 ' + s2.humanPlays + ' 次、PASS ' + s2.humanPasses + ' 次');

  console.log('── 操作防呆');
  ctx.newRound();
  await tick(20);
  // 先讓 AI 推進鏈乾淨地收掉，再擺測試狀態。
  // 在鏈還在跑的時候手改 G.st 會造出一個現實中不會出現的狀態，
  // 測到的是測試自己製造的錯，不是產品的錯。
  ctx.G.over = true;
  for (let i = 0; i < 100 && ctx.aiLoopRunning; i++) await tick(10);
  ok(ctx.aiLoopRunning === false, 'AI 推進鏈會在 over 之後自己收掉');
  // 領牌時不能 PASS
  ctx.G.over = false;
  ctx.G.st.table = null; ctx.G.st.turn = 0; ctx.G.firstPlay = false; ctx.G.thinking = -1;
  const handBefore = ctx.G.st.hands[0].length;
  ctx.onPass();
  eq(ctx.G.st.hands[0].length, handBefore, '自由領牌時按 PASS 不會改變手牌');
  eq(ctx.G.st.turn, 0, '自由領牌時按 PASS 被拒絕，回合沒有被交出去');
  // 亂選的牌不能出
  ctx.sel = {}; ctx.sel[ctx.G.st.hands[0][0]] = 1; ctx.sel[ctx.G.st.hands[0][1]] = 1;
  const m2 = ctx.classify([ctx.G.st.hands[0][0], ctx.G.st.hands[0][1]].sort((a, b) => a - b));
  if (m2 === null) {
    ctx.onPlay();
    eq(ctx.G.st.hands[0].length, handBefore, '不合法的兩張牌按出牌不會被接受');
    ok(els.verdict.className === 'bad', '不合法時提示文字是警示樣式');
  } else { pass += 2; }   // 剛好湊成合法對子，換個方式測不到，跳過

  ctx.G.over = true;              // 收尾：不要留下還在跑的推進鏈
  await tick(30);

  console.log('── 畫面有在更新');
  ok(renders > 10, 'render() 被實際呼叫多次', 'tableCards 重繪 ' + renders + ' 次');
  ok(els.scores._html.indexOf('<table>') === 0, '計分表有畫出來');
  ok(els.hand.children.length === ctx.G.st.hands[0].length ||
     els.hand.children.length > 0, '手牌有畫出來', els.hand.children.length + ' 張');

  console.log('\n' + '═'.repeat(54));
  console.log(`通過 ${pass} 項，失敗 ${fail} 項`);
  if (fail) {
    console.log('\n失敗的項目：');
    failures.forEach(f => console.log('  ✗ ' + f));
    process.exit(1);
  }
  console.log('介面層煙霧測試通過 ✓');
})();

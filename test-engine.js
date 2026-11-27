/* 規則層與狀態層的測試。
   直接從 big-two.html 抽出 <script id="engine"> 的原始碼來跑，
   所以測的就是遊戲實際執行的那一份程式，不會有複製出來的副本漂移。
   跑法：node test-engine.js                                        */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, 'big-two.html'), 'utf8');
const m = html.match(/<script id="engine">([\s\S]*?)<\/script>/);
if (!m) { console.error('找不到 <script id="engine">'); process.exit(1); }

const ctx = { Math, Date, Object, Infinity, console };
vm.createContext(ctx);
vm.runInContext(m[1], ctx, { filename: 'engine.js' });

const {
  RANKS, SUITS, CT, CT_NAME, rankOf, suitOf, cardName, classify, beats,
  genMoves, GameState, penaltyOf, payoffs, rewardVec, minTurns, STRAIGHT_PATTERNS,
  dealAll, finderOfClubThree, ismctsDecide, PROFILES, playout, heuristicMove,
  buildWorldPool, moveKey
} = ctx;

/* ---------- 測試骨架 ---------- */
let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra ? '  ' + extra : '')); }
}
function eq(a, b, name) { ok(a === b, name, `(得到 ${a}，預期 ${b})`); }
function group(n) { console.log('\n── ' + n); }

/* 用人話指定一張牌：'C3' = 梅花3, 'SA' = 黑桃A, 'H10' = 愛心10 */
const SUIT_LETTER = { C: 0, D: 1, H: 2, S: 3 };
function card(str) {
  const s = SUIT_LETTER[str[0]];
  const r = RANKS.indexOf(str.slice(1));
  if (s === undefined || r < 0) throw new Error('壞牌名: ' + str);
  return r * 4 + s;
}
const H = (...names) => names.map(card).sort((a, b) => a - b);
const show = cs => cs.map(cardName).join(' ');

/* =========================================================
   1. 牌的編碼與排序
   ========================================================= */
group('牌的編碼：梅花3 最小、黑桃2 最大');
eq(card('C3'), 0, 'ordinal: 梅花3 應為 0');
eq(card('S2'), 51, 'ordinal: 黑桃2 應為 51');
ok(card('C3') < card('D3') && card('D3') < card('H3') && card('H3') < card('S3'),
   '花色序 梅花 < 方塊 < 愛心 < 黑桃');
ok(card('SK') < card('CA'), '點數優先於花色：黑桃K < 梅花A');
ok(card('CA') < card('C2'), '2 比 A 大');
ok(card('S2') > card('SA'), '黑桃2 是全場最大的單張');

/* =========================================================
   2. 牌型辨識
   ========================================================= */
group('牌型辨識');
eq(classify(H('C3')).type, CT.SINGLE, '單張');
eq(classify(H('C7', 'D7')).type, CT.PAIR, '對子');
ok(classify(H('C7', 'D8')) === null, '不同點數兩張 → 不合法');
/* 三張一律不合法（2026-11-27 規則變更）。
   這兩項原本斷言「三條是合法牌型」，依舊規則寫的，已同步修正。 */
ok(classify(H('C7', 'D7', 'H7')) === null, '三條 7-7-7 不合法（不可出三張）');
ok(classify(H('C7', 'D7', 'H8')) === null, '任何三張都不合法');
ok(classify(H('C7', 'D7', 'H7', 'S7')) === null, '四張單獨出 → 不合法（鐵支是五張）');

eq(classify(H('C3', 'D4', 'H5', 'S6', 'C7')).type, CT.STRAIGHT, '順子 3-4-5-6-7');
eq(classify(H('C10', 'DJ', 'HQ', 'SK', 'CA')).type, CT.STRAIGHT, '順子 10-J-Q-K-A（第 9 種順型）');
eq(classify(H('C3', 'D5', 'H6', 'S7', 'C8')), null, '不連續 → 不是順子');

/* 同花（五張同花色、點數不連續）已移除，不再是合法牌型（2026-11-27）。
   這一項原本斷言「同花是合法牌型」，依舊規則寫的，已同步修正。 */
ok(classify(H('C3', 'C5', 'C7', 'C9', 'CJ')) === null, '同花已移除，不是合法牌型');
eq(classify(H('C3', 'D7', 'H7', 'S7', 'C7')).type, CT.FOUR, '鐵支（四同點＋墊牌）');
eq(classify(H('C7', 'D7', 'H7', 'C9', 'D9')).type, CT.FULL_HOUSE, '葫蘆');
eq(classify(H('C3', 'C4', 'C5', 'C6', 'C7')).type, CT.STRAIGHT_FLUSH, '同花順');
ok(classify(H('C3', 'C4', 'C5', 'C6', 'C7')).isBomb, '同花順是炸彈');
ok(classify(H('C3', 'D7', 'H7', 'S7', 'C7')).isBomb, '鐵支是炸彈');
// 同花已不是合法牌型，原本的 isBomb 檢查已無對象可測，移除。

/* 順子規則（2026-11-27 修訂）
   本遊戲只允許 10 種固定順型，A-2-3-4-5 最小、2-3-4-5-6 最大。

   注意：這一組原本斷言「A-2-3-4-5 不成立」「2-3-4-5-6 不成立」
   「10-J-Q-K-A 是最大順子」，那是依 2026-11-25 確認的舊規則
   （順子不可跨 A/2）寫的。確認過是規則變更、不是實作退步後才改。 */
const S10 = [
  ['CA', 'D2', 'H3', 'S4', 'C5'],     //  1 最小
  ['C3', 'D4', 'H5', 'S6', 'C7'],     //  2
  ['C4', 'D5', 'H6', 'S7', 'C8'],     //  3
  ['C5', 'D6', 'H7', 'S8', 'C9'],     //  4
  ['C6', 'D7', 'H8', 'S9', 'C10'],    //  5
  ['C7', 'D8', 'H9', 'S10', 'CJ'],    //  6
  ['C8', 'D9', 'H10', 'SJ', 'CQ'],    //  7
  ['C9', 'D10', 'HJ', 'SQ', 'CK'],    //  8
  ['C10', 'DJ', 'HQ', 'SK', 'CA'],    //  9
  ['C2', 'D3', 'H4', 'S5', 'C6']      // 10 最大
];
group('順子：只允許這 10 種順型');
S10.forEach((n, i) => {
  const m = classify(H(...n));
  ok(m !== null && m.type === CT.STRAIGHT,
     '順型 ' + (i + 1) + ' 合法：' + n.join('-'), m ? CT_NAME[m.type] : '被判為非法');
});
for (let i = 1; i < S10.length; i++)
  ok(beats(classify(H(...S10[i])), classify(H(...S10[i - 1]))),
     '順型 ' + (i + 1) + ' 壓得過順型 ' + i);
ok(!beats(classify(H(...S10[0])), classify(H(...S10[1]))),
   'A-2-3-4-5 是最小順子，壓不過 3-4-5-6-7');
ok(beats(classify(H('C2', 'D3', 'H4', 'S5', 'C6')), classify(H('C10', 'DJ', 'HQ', 'SK', 'CA'))),
   '2-3-4-5-6 是最大順子，壓得過 10-J-Q-K-A');

group('順子：強度順序不可以亂');
{
  // 10 順型 × 4 種「第一張花色」= 40 種強度，必須嚴格遞增且互不相同。
  // 其餘四張刻意交錯花色，避免整手同花而變成同花順。
  let prev = -1, mono = true, allStraight = true;
  const keys = new Set();
  for (let p = 0; p < STRAIGHT_PATTERNS.length; p++)
    for (let su = 0; su < 4; su++) {
      const cs = STRAIGHT_PATTERNS[p]
        .map((r, i) => r * 4 + (i === 0 ? su : (i % 2 ? 1 : 0)))
        .sort((a, b) => a - b);
      const m = classify(cs);
      if (!m || m.type !== CT.STRAIGHT) { allStraight = false; continue; }
      keys.add(m.key);
      if (m.key <= prev) mono = false;
      prev = m.key;
    }
  ok(allStraight, '10 順型 × 4 種第一張花色全部判為順子（沒有誤判成同花順）');
  ok(mono, '順子的 key 依「順型 → 第一張花色」嚴格遞增，順序不亂');
  eq(keys.size, 40, '40 種順子強度互不相同');
  eq(Math.min(...keys), 0, '最小順子 key = 0（第一張 ♣A 的 A-2-3-4-5）');
  eq(Math.max(...keys), 39, '最大順子 key = 39（第一張 ♠2 的 2-3-4-5-6）');
}

group('順子：規格指定必須非法的組合');
[['CJ', 'DQ', 'HK', 'SA', 'C2'],
 ['CQ', 'DK', 'HA', 'S2', 'C3'],
 ['CK', 'DA', 'H2', 'S3', 'C4'],
 ['C3', 'D4', 'H6', 'S7', 'C8'],
 ['C2', 'D3', 'H5', 'S6', 'C7']].forEach(n => {
  const m = classify(H(...n));
  ok(m === null, n.join('-') + ' 不是合法牌型', m ? '竟判為 ' + CT_NAME[m.type] : '');
});

group('同花順：共用同一份順型判定，不放寬條件');
{
  // 10 種順型 × 4 花色 = 40 個同花順，key 必須互不相同且嚴格遞增
  let prevKey = -1, allSF = true, mono = true;
  const keys = new Set();
  for (let p = 0; p < STRAIGHT_PATTERNS.length; p++)
    for (let su = 0; su < 4; su++) {
      const cs = STRAIGHT_PATTERNS[p].map(r => r * 4 + su).sort((a, b) => a - b);
      const m = classify(cs);
      if (!m || m.type !== CT.STRAIGHT_FLUSH) { allSF = false; continue; }
      keys.add(m.key);
      if (m.key <= prevKey) mono = false;
      prevKey = m.key;
    }
  ok(allSF, '10 種順型 × 4 花色全部判為同花順');
  ok(mono, '同花順的 key 依「順型 → 花色」嚴格遞增');
  eq(keys.size, 40, '40 個同花順的 key 互不相同');
  eq(Math.min(...keys), 0, '最小同花順 key = 0（梅花 A-2-3-4-5）');
  eq(Math.max(...keys), 39, '最大同花順 key = 39（黑桃 2-3-4-5-6）');
}
eq(classify(H('CA', 'C2', 'C3', 'C4', 'C5')).type, CT.STRAIGHT_FLUSH, '梅花 A-2-3-4-5 是同花順');
eq(classify(H('S2', 'S3', 'S4', 'S5', 'S6')).type, CT.STRAIGHT_FLUSH, '黑桃 2-3-4-5-6 是同花順');
ok(beats(classify(H('S2', 'S3', 'S4', 'S5', 'S6')), classify(H('CA', 'C2', 'C3', 'C4', 'C5'))),
   '最大同花順壓得過最小同花順');
ok(!beats(classify(H('CA', 'C2', 'C3', 'C4', 'C5')), classify(H('S2', 'S3', 'S4', 'S5', 'S6'))),
   '最小同花順壓不過最大同花順');
/* 同花已移除：同花色但順型非法時，原本降級成「同花」，現在直接不合法。
   這兩項原本斷言「→ 同花」，依舊規則寫的，已同步修正。 */
ok(classify(H('CJ', 'CQ', 'CK', 'CA', 'C2')) === null,
   '梅花 J-Q-K-A-2：同花色但順型非法 → 不合法（同花已移除）');
ok(classify(H('CK', 'CA', 'C2', 'C3', 'C4')) === null,
   '梅花 K-A-2-3-4：同花色但順型非法 → 不合法（同花已移除）');
eq(classify(H('CA', 'C2', 'C3', 'C4', 'D5')).type, CT.STRAIGHT,
   '只有四張同花色 → 是順子，不是同花順');

group('走步產生：繞圈順型要真的被產生出來');
{
  const ms = genMoves(H('CA', 'D2', 'H3', 'S4', 'C5', 'SK', 'HQ', 'C9'), null);
  ok(ms.some(m => m.type === CT.STRAIGHT), '自由領牌時 A-2-3-4-5 會被產生');
}
{
  const ms = genMoves(H('C2', 'D3', 'H4', 'S5', 'C6', 'S9'),
                      classify(H('C10', 'DJ', 'HQ', 'SK', 'CA')));
  ok(ms.some(m => m.type === CT.STRAIGHT), '2-3-4-5-6 會被產生來壓 10-J-Q-K-A');
}
{
  const ms = genMoves(H('C10', 'DJ', 'HQ', 'SK', 'CA'),
                      classify(H('C2', 'D3', 'H4', 'S5', 'C6')));
  ok(!ms.some(m => m.type === CT.STRAIGHT), '沒有順子壓得過最大順子 2-3-4-5-6');
}
{
  const ms = genMoves(H('S2', 'S3', 'S4', 'S5', 'S6', 'C9'),
                      classify(H('C10', 'DJ', 'HQ', 'SK', 'CA')));
  ok(ms.some(m => m.type === CT.STRAIGHT_FLUSH), '最大同花順會被產生');
}
{
  /* 同順型只能靠第一張的花色壓過去 —— 這是「比第一張」最容易做錯的地方：
     產生器若還在換最後一張的花色，就永遠找不到合法的壓法。 */
  const table = classify(H('C3', 'S4', 'S5', 'S6', 'S7'));        // 第一張 ♣3
  const hand = H('D3', 'H3', 'C4', 'C5', 'C6', 'C7', 'S9');        // 手上有 ♦3、♥3
  const ms = genMoves(hand, table);
  ok(ms.some(m => m.type === CT.STRAIGHT),
     '手上有更大的第一張時，壓得過同順型的順子會被產生');
  ok(ms.filter(m => m.type === CT.STRAIGHT).every(m => beats(m, table)),
     '產生的每個順子都真的壓得過檯面');
}
{
  // 反面：第一張是全場最小的 ♣3，同順型沒有任何人壓得過
  const table = classify(H('C3', 'D4', 'D5', 'D6', 'D7'));
  const ms = genMoves(H('S4', 'S5', 'S6', 'S7', 'H3', 'S9'), table);
  ok(!ms.some(m => m.type === CT.STRAIGHT && m.key === table.key),
     '第一張 ♣3 的 3-4-5-6-7 是該順型最小，不會產生同強度的「壓法」');
}

group('不可出同花（2026-11-27 移除）');
[['C3', 'C5', 'C7', 'C9', 'CJ'],       // 隨機跳點的同花色
 ['H6', 'H7', 'H8', 'HQ', 'H2'],       // 使用者回報的實際案例：6-7-8-Q-2 同花色
 ['S3', 'S4', 'S5', 'S7', 'S9'],
 ['D10', 'DJ', 'DQ', 'DK', 'D2']].forEach(n => {
  const m = classify(H(...n));
  ok(m === null, n.join('-') + ' 同花色但不連續 → 不合法（已移除同花）',
     m ? '竟判為 ' + CT_NAME[m.type] : '');
});
eq(classify(H('C3', 'C4', 'C5', 'C6', 'C7')).type, CT.STRAIGHT_FLUSH,
   '同花色且連續 → 仍然是同花順（同花順沒被動到）');
{
  // 掃一遍：任何手牌、任何檯面，走步產生都不該吐出同花
  let flushes = 0, checked = 0;
  for (let t = 0; t < 150; t++) {
    const hands = dealAll();
    const opts = genMoves(hands[1], null);
    const table = t % 5 === 0 ? null : opts[(Math.random() * opts.length) | 0];
    const ms = genMoves(hands[0], table);
    checked += ms.length;
    flushes += ms.filter(m => m.type === CT.FLUSH).length;
  }
  eq(flushes, 0, `走步產生掃過 ${checked} 個走步，沒有任何一個是同花`);
}

group('不可出三張');
[['CJ', 'DJ', 'HJ'],                 // 三條
 ['C5', 'D6', 'H7'],                 // 三連張
 ['C5', 'C6', 'C7'],                 // 同花三連張
 ['C3', 'D8', 'SK'],                 // 隨便三張
 ['CJ', 'DJ', 'SJ']].forEach(n => {
  const m = classify(H(...n));
  ok(m === null, n.join('-') + ' 不合法', m ? '竟判為 ' + CT_NAME[m.type] : '');
});
eq(classify(H('C7', 'D7', 'H7', 'C9', 'D9')).type, CT.FULL_HOUSE,
   '葫蘆仍然合法 —— 三條只是不能單獨成一手，它還存在於葫蘆內部');
eq(classify(H('C3', 'D7', 'H7', 'S7', 'C7')).type, CT.FOUR,
   '鐵支仍然合法（四同點＋墊牌，共五張）');
{
  // 掃一遍：任何手牌、任何檯面，走步產生都不該吐出三張
  let threes = 0, checked = 0;
  for (let t = 0; t < 120; t++) {
    const hands = dealAll();
    const opts = genMoves(hands[1], null);
    const table = t % 5 === 0 ? null : opts[(Math.random() * opts.length) | 0];
    const ms = genMoves(hands[0], table);
    checked += ms.length;
    threes += ms.filter(m => m.cards.length === 3).length;
  }
  eq(threes, 0, `走步產生掃過 ${checked} 個走步，沒有任何一個是三張`);
}

group('同一張牌不能用兩次');
ok(classify([0, 0]) === null, '重複的牌 → 不合法');

/* =========================================================
   3. 比大小
   ========================================================= */
group('同型才比大小');
const straight = classify(H('C3', 'D4', 'H5', 'S6', 'C7'));
const fullhouse = classify(H('C9', 'D9', 'H9', 'CK', 'DK'));
ok(!beats(fullhouse, straight), '葫蘆壓不過順子（同型才比）');
ok(!beats(straight, fullhouse), '順子也壓不過葫蘆');
// 同花已移除（2026-11-27），原本這裡測「同花壓不過順子」已無意義（同花根本不存在）。
ok(classify(H('C3', 'C5', 'C7', 'C9', 'CJ')) === null, '同花已不是合法牌型');
ok(beats(classify(H('C7', 'D8', 'H9', 'S10', 'CJ')), straight), '更大的順子壓得過順子');
/* 同順型之間比「第一張」的花色（2026-11-27 指定）。
   這三項原本斷言「同為 3-7 順子時比頂張的 7」，是依先前的頂張規則寫的；
   新規則一律比第一張，所以 3-4-5-6-7 比的是 3，不是 7。 */
ok(beats(classify(H('D3', 'C4', 'C5', 'C6', 'C7')), classify(H('C3', 'S4', 'S5', 'S6', 'S7'))),
   '同為 3-4-5-6-7：第一張 ♦3 勝 ♣3 → 壓得過（其餘四張較小也不影響）');
ok(!beats(classify(H('C3', 'S4', 'S5', 'S6', 'S7')), classify(H('D3', 'C4', 'C5', 'C6', 'C7'))),
   '反向：第一張 ♣3 壓不過 ♦3');
ok(!beats(classify(H('C3', 'D4', 'H5', 'S6', 'D7')), classify(H('C3', 'D4', 'H5', 'S6', 'C7'))),
   '第一張相同（都是 ♣3）→ 壓不過，不看後面的牌（♦7 勝 ♣7 已不影響大小）');
ok(!beats(straight, straight), '一模一樣的牌型壓不過自己（必須嚴格大於）');
ok(beats(classify(H('SA', 'C2', 'C3', 'C4', 'C5')), classify(H('CA', 'S2', 'S3', 'S4', 'S5'))),
   'A-2-3-4-5：第一張 ♠A 勝 ♣A → 壓得過');
ok(beats(classify(H('S2', 'C3', 'C4', 'C5', 'C6')), classify(H('C2', 'S3', 'S4', 'S5', 'S6'))),
   '2-3-4-5-6：第一張 ♠2 勝 ♣2 → 壓得過');
ok(beats(classify(H('C10', 'SJ', 'SQ', 'SK', 'SA')), classify(H('C10', 'DJ', 'DQ', 'DK', 'DA'))) === false,
   '10-J-Q-K-A：第一張都是 ♣10 → 壓不過');

group('單張 / 對子');
ok(beats(classify(H('D7')), classify(H('C7'))), '同點數比花色：方塊7 > 梅花7');
ok(beats(classify(H('C8')), classify(H('S7'))), '點數優先：梅花8 > 黑桃7');
ok(!beats(classify(H('C7')), classify(H('D7'))), '梅花7 壓不過方塊7');
ok(beats(classify(H('H7', 'S7')), classify(H('C7', 'D7'))), '對子比最大張');
ok(classify(H('C8', 'D8', 'H8')) === null && classify(H('C7', 'D7', 'H7')) === null,
   '三條兩邊都不合法，所以沒有「三條比點數」這回事');

group('炸彈：任何檯面都能丟');
const quad7 = classify(H('C7', 'D7', 'H7', 'S7', 'C3'));
const quadK = classify(H('CK', 'DK', 'HK', 'SK', 'C3'));
const sf = classify(H('C3', 'C4', 'C5', 'C6', 'C7'));
ok(beats(quad7, classify(H('S2'))), '鐵支壓得過黑桃2（單張檯面）');
ok(beats(quad7, classify(H('H2', 'S2'))), '鐵支壓得過一對2');
ok(beats(quad7, straight), '鐵支壓得過順子');
ok(beats(quad7, fullhouse), '鐵支壓得過葫蘆');
ok(beats(sf, quad7), '同花順 > 鐵支');
ok(!beats(quad7, sf), '鐵支壓不過同花順');
ok(beats(quadK, quad7), '鐵支之間比四張的點數');
ok(!beats(quad7, quadK), '小鐵支壓不過大鐵支');
ok(!beats(classify(H('S2')), quad7), '單張黑桃2 壓不過鐵支');
ok(beats(straight, null), '自由領牌時什麼都能出');

/* =========================================================
   4. 走步產生：壓得過的牌一定找得到
   ========================================================= */
group('走步產生：完整性');
{
  // 檯面是梅花7，手上有方塊7 → 一定要找得到
  const hand = H('D7', 'C3', 'S10', 'HQ');
  const ms = genMoves(hand, classify(H('C7')));
  ok(ms.some(m => m.cards.length === 1 && m.cards[0] === card('D7')),
     '檯面梅花7，手上方塊7 要被產生', show(ms.flatMap(m => m.cards)));
  ok(ms.every(m => beats(m, classify(H('C7')))), '產生的每一步都壓得過檯面');
}
{
  // 檯面是一對梅花7+方塊7，手上有愛心7+黑桃7 → 必須找到
  const hand = H('H7', 'S7', 'C3', 'D4');
  const ms = genMoves(hand, classify(H('C7', 'D7')));
  ok(ms.some(m => m.type === CT.PAIR), '同點數的高花色對子要被產生');
}
{
  // 檯面是葫蘆，手上有更大的葫蘆
  const hand = H('CK', 'DK', 'HK', 'C4', 'D4', 'S9');
  const ms = genMoves(hand, classify(H('C9', 'D9', 'H9', 'C3', 'D3')));
  ok(ms.some(m => m.type === CT.FULL_HOUSE), 'K 的葫蘆要能壓 9 的葫蘆');
}
{
  // 檯面是單張，手上有鐵支 → 炸彈必須出現在動作集合裡
  const hand = H('C7', 'D7', 'H7', 'S7', 'C3');
  const ms = genMoves(hand, classify(H('S2')));
  ok(ms.some(m => m.type === CT.FOUR), '單張檯面下鐵支要被產生');
}
{
  // 檯面是順子，手上做得出同花順
  const hand = H('C3', 'C4', 'C5', 'C6', 'C7', 'SK');
  const ms = genMoves(hand, classify(H('D3', 'H4', 'S5', 'C6', 'D7')));
  ok(ms.some(m => m.type === CT.STRAIGHT_FLUSH), '同花順要被產生');
}
{
  // 檯面是五張順子，手上只有對子 → 完全無法應付，只能 PASS
  const hand = H('C7', 'D7', 'CK', 'DK');
  const ms = genMoves(hand, classify(H('C3', 'D4', 'H5', 'S6', 'C7')));
  eq(ms.length, 0, '五張檯面下手上沒有五張牌型 → 無合法走步');
}
{
  // 自由領牌：13 張手牌應該產生一堆選擇，且全部合法
  const hands = dealAll();
  const ms = genMoves(hands[0], null);
  ok(ms.length >= 13, '自由領牌至少有 13 個單張可選', 'got ' + ms.length);
  ok(ms.every(m => classify(m.cards) !== null), '每個產生的走步都是合法牌型');
  ok(ms.every(m => m.cards.every(c => hands[0].includes(c))), '產生的走步只用手上有的牌');
}

group('走步產生：窮舉交叉驗證（隨機手牌 vs 暴力枚舉）');
{
  // 對隨機手牌，暴力枚舉所有 1/2/3/5 張組合，確認：
  // 凡是「暴力法找得到能壓檯面的牌型」，genMoves 也一定給出同牌型的代表。
  let checked = 0, missing = 0;
  const combos = (arr, k) => {
    const res = [];
    const rec = (start, cur) => {
      if (cur.length === k) { res.push(cur.slice()); return; }
      for (let i = start; i < arr.length; i++) { cur.push(arr[i]); rec(i + 1, cur); cur.pop(); }
    };
    rec(0, []); return res;
  };
  for (let trial = 0; trial < 60; trial++) {
    const hands = dealAll();
    const hand = hands[0];
    // 隨機造一個檯面（用另一家的牌，確保不與 hand 重疊）
    const tableMoves = genMoves(hands[1], null);
    const table = trial % 7 === 0 ? null : tableMoves[(Math.random() * tableMoves.length) | 0];
    const got = genMoves(hand, table);
    const gotTypes = new Set(got.map(m => m.type));
    const bruteTypes = new Set();
    for (const k of [1, 2, 3, 5]) {
      for (const cs of combos(hand, k)) {
        const c = classify(cs);
        if (c && beats(c, table)) bruteTypes.add(c.type);
      }
    }
    checked++;
    for (const t of bruteTypes) if (!gotTypes.has(t)) {
      missing++;
      if (missing <= 3) console.log('   漏掉牌型 ' + CT_NAME[t] + '：手牌 ' + show(hand) +
        '，檯面 ' + (table ? CT_NAME[table.type] + ' ' + show(table.cards) : '自由'));
    }
  }
  eq(missing, 0, `${checked} 組隨機手牌中，genMoves 沒有漏掉任何可壓的牌型`);
}

/* =========================================================
   5. 狀態層：play / rollback 必須完全可逆
   ========================================================= */
group('play / rollback 可逆性');
{
  const hands = dealAll();
  const st = new GameState(hands.map(h => h.slice()), 0, null, 0, 0);
  const snap = () => JSON.stringify([st.hands, st.turn, st.table, st.tableOwner,
                                     st.consecutivePasses, st.winner]);
  const before = snap();
  const undos = [];
  for (let i = 0; i < 40 && !st.isTerminal(); i++) {
    undos.push(st.play(heuristicMove(st)));
  }
  ok(snap() !== before, '走了 40 步後狀態確實改變了');
  while (undos.length) st.rollback(undos.pop());
  eq(snap(), before, 'rollback 回到完全相同的狀態（含手牌順序）');
}

group('PASS 不鎖人：連續三家 pass 才收檯面');
{
  const hands = [H('C3', 'C4'), H('D5', 'D6'), H('H7', 'H8'), H('S9', 'S10')];
  const st = new GameState(hands, 0, null, 0, 0);
  st.play(classify(H('C3')));          // 0 出梅花3
  eq(st.turn, 1, '輪到座位 1');
  st.play(null); st.play(null); st.play(null);   // 1,2,3 都 pass
  ok(st.table === null, '三家 pass 後檯面被清空');
  eq(st.turn, 0, '檯面收給原出牌者，由他自由領牌');
  eq(st.consecutivePasses, 0, 'pass 計數歸零');
}
{
  // pass 不鎖人：pass 過的人下一圈還能出
  const hands = [H('C3', 'S2'), H('D5', 'D6'), H('H7', 'H8'), H('S9', 'S10')];
  const st = new GameState(hands, 1, classify(H('C4')), 1, 0);
  st.turn = 0;
  st.play(null);                       // 座位 0 先 pass
  st.turn = 0;                          // 人為把輪次轉回座位 0
  const ms = st.legalMoves();
  ok(ms.length > 0, 'pass 過的玩家輪回來仍然可以出牌（不鎖人）');
}

group('終局判定與計分');
{
  const hands = [H('C3'), H('D5', 'D6'), H('H7', 'H8'), H('S9', 'S10')];
  const st = new GameState(hands, 0, null, 0, 0);
  st.play(classify(H('C3')));
  ok(st.isTerminal(), '有人出完牌 → 終局');
  eq(st.winner, 0, '贏家是座位 0');
  eq(JSON.stringify(st.remaining()), '[0,2,2,2]', '剩牌張數');
}
eq(penaltyOf(0), 0, '出完牌不扣分');
eq(penaltyOf(7), 7, '7 張：單倍');
eq(penaltyOf(8), 16, '8 張：雙倍');
eq(penaltyOf(9), 18, '9 張：雙倍');
eq(penaltyOf(10), 30, '10 張：三倍');
eq(penaltyOf(12), 36, '12 張：三倍');
eq(penaltyOf(13), 52, '13 張全留：四倍');
{
  const p = payoffs([0, 13, 13, 13]);
  eq(p[0], 156, '一家出完、三家滿手 → 贏家拿 156');
  eq(p[0] + p[1] + p[2] + p[3], 0, '計分是零和');
  const r = rewardVec([0, 13, 13, 13]);
  eq(r[0], 1, '報酬正規化後贏家為 1');
  ok(r[1] < 0.5 && r[2] < 0.5, '輸家報酬低於 0.5');
}
{
  // 報酬必須能分辨「輸多少」，不然 AI 輸定了就會亂出牌
  const a = rewardVec([0, 2, 5, 5])[1];
  const b = rewardVec([0, 12, 5, 5])[1];
  ok(a > b, '同樣是輸，剩 2 張的報酬高於剩 12 張（AI 才會持續清牌）');
}

/* =========================================================
   6. 手牌拆解估值
   ========================================================= */
group('minTurns 手牌拆解');
eq(minTurns(H('C3')), 1, '一張 → 1 回合');
eq(minTurns(H('C3', 'D3')), 1, '一對 → 1 回合');
eq(minTurns(H('C3', 'D4')), 2, '兩張雜牌 → 2 回合');
eq(minTurns(H('C3', 'D4', 'H5', 'S6', 'C7')), 1, '一個順子 → 1 回合');
eq(minTurns(H('C3', 'D3', 'H3', 'C4', 'D4')), 1, '一個葫蘆 → 1 回合');
ok(minTurns(H('C3', 'D4', 'H5', 'S6', 'C7', 'D9')) === 2,
   '順子＋一張散牌 → 2 回合');
{
  const hands = dealAll();
  const t = minTurns(hands[0]);
  ok(t >= 1 && t <= 13, '13 張手牌的拆解回合數在合理範圍', 'got ' + t);
}

/* =========================================================
   7. playout 與 ISMCTS：會不會跑、會不會壞狀態
   ========================================================= */
group('啟發式 playout');
{
  const hands = dealAll();
  const st = new GameState(hands.map(h => h.slice()), 0, null, 0, 0);
  const before = JSON.stringify([st.hands, st.turn, st.table]);
  const rv = playout(st, 200);
  eq(JSON.stringify([st.hands, st.turn, st.table]), before,
     'playout 跑完後把狀態完整還原');
  eq(rv.length, 4, '報酬是四人向量');
  ok(rv.every(v => v >= 0 && v <= 1), '報酬都在 [0,1]');
  ok(Math.abs(rv.reduce((a, b) => a + b, 0) - 2) < 1e-9,
     '零和計分正規化後四人報酬總和恆為 2', 'got ' + rv.reduce((a, b) => a + b, 0));
}
{
  // playout 一定要能跑到終局，不能卡死
  let finished = 0;
  for (let i = 0; i < 40; i++) {
    const hands = dealAll();
    const st = new GameState(hands.map(h => h.slice()), 0, null, 0, 0);
    const stack = [];
    let plies = 0;
    while (!st.isTerminal() && plies < 400) { stack.push(st.play(heuristicMove(st))); plies++; }
    if (st.isTerminal()) finished++;
  }
  eq(finished, 40, '40 場啟發式對局全部正常結束（沒有卡死的局）');
}

group('ISMCTS 決策');
{
  const hands = dealAll();
  const seat = finderOfClubThree(hands);
  const obs = {
    seat, myHand: hands[seat].slice(), handSizes: hands.map(h => h.length),
    played: [], passHistory: [], table: null, tableOwner: seat,
    turn: seat, consecutivePasses: 0
  };
  const fast = { timeBudgetMs: 400, iterationCap: 4000, useBeliefWeighting: true,
                 poolSize: 16, c: 0.7, maxPlies: 90 };
  const res = ismctsDecide(obs, fast);
  ok(res.iters > 50, 'ISMCTS 在 400ms 內跑了足夠的迭代', 'iters=' + res.iters);
  ok(res.cards !== null, '自由領牌時不會選 PASS');
  ok(res.cards.every(c => hands[seat].includes(c)), '選出的牌都在自己手上');
  ok(classify(res.cards) !== null, '選出的牌是合法牌型', show(res.cards));
  console.log('   開局決策：' + show(res.cards) + '  (' +
              CT_NAME[classify(res.cards).type] + ', ' + res.iters + ' iters)');
}
{
  // 完全壓不過時必須 PASS
  const obs = {
    seat: 0, myHand: H('C3', 'D4'), handSizes: [2, 5, 5, 5], played: [],
    passHistory: [], table: classify(H('C7', 'D8', 'H9', 'S10', 'CJ')),
    tableOwner: 1, turn: 0, consecutivePasses: 0
  };
  const res = ismctsDecide(obs, PROFILES.medium);
  ok(res.cards === null, '壓不過五張順子時回 PASS');
}
{
  // 必勝一步：手上只剩一張，檯面壓得過 → 必須出掉贏
  const obs = {
    seat: 0, myHand: H('S2'), handSizes: [1, 4, 4, 4], played: [],
    passHistory: [], table: classify(H('C7')), tableOwner: 1,
    turn: 0, consecutivePasses: 0
  };
  const res = ismctsDecide(obs, { timeBudgetMs: 300, iterationCap: 3000,
    useBeliefWeighting: false, poolSize: 8, c: 0.7, maxPlies: 90 });
  ok(res.cards !== null && res.cards[0] === card('S2'),
     '最後一張壓得過時一定出掉（直接贏）', res.cards ? show(res.cards) : 'PASS');
}

group('信念取樣：世界必須與觀測一致');
{
  const hands = dealAll();
  const obs = {
    seat: 0, myHand: hands[0].slice(), handSizes: hands.map(h => h.length),
    played: [], passHistory: [], table: null, tableOwner: 0,
    turn: 0, consecutivePasses: 0
  };
  const pool = buildWorldPool(obs, PROFILES.strong);
  eq(pool.length, PROFILES.strong.poolSize, '世界池大小正確');
  let bad = 0;
  for (const w of pool) {
    if (JSON.stringify(w.hands[0]) !== JSON.stringify(hands[0])) bad++;     // 自己的手牌不能被亂改
    const all = w.hands.flat();
    if (new Set(all).size !== 52) bad++;                                     // 52 張不重不漏
    for (let s = 0; s < 4; s++) if (w.hands[s].length !== obs.handSizes[s]) bad++;
  }
  eq(bad, 0, '每個取樣世界都：自己手牌不變、52 張不重不漏、各家張數正確');
}
{
  // 已出的牌不能再被發到任何人手上
  const hands = dealAll();
  const played = hands[1].slice(0, 4);
  const obs = {
    seat: 0, myHand: hands[0].slice(),
    handSizes: [13, 9, 13, 13], played, passHistory: [],
    table: null, tableOwner: 0, turn: 0, consecutivePasses: 0
  };
  const pool = buildWorldPool(obs, PROFILES.medium);
  let leaked = 0;
  for (const w of pool) for (const c of played) if (w.hands.flat().includes(c)) leaked++;
  eq(leaked, 0, '已經打出去的牌不會再出現在任何人手上');
}

/* =========================================================
   7b. 難度分檔
   ========================================================= */
group('難度分檔：弱 / 中 / 強');
{
  const { PROFILES } = ctx;
  ok(PROFILES.weak && PROFILES.medium && PROFILES.strong, '三檔都存在');
  // 搜尋量必須有明顯階梯。先前中檔 2500、強檔實測只跑到 3400，
  // 兩檔只差 38%，玩家感覺不到差別 —— 這個測試就是在防那件事復發。
  ok(PROFILES.weak.iterationCap < PROFILES.medium.iterationCap,
     '弱檔的迭代上限低於中檔');
  ok(PROFILES.medium.iterationCap * 3 < PROFILES.strong.iterationCap,
     '強檔的迭代上限至少是中檔的 3 倍（階梯要看得出來）');
  ok(PROFILES.medium.iterationCap >= PROFILES.weak.iterationCap * 3,
     '中檔的迭代上限至少是弱檔的 3 倍');
  // 探索係數越弱越高：想得淺又分心，但不是亂出牌
  ok(PROFILES.weak.c > PROFILES.medium.c && PROFILES.medium.c > PROFILES.strong.c,
     '探索係數 弱 > 中 > 強');
  ok(PROFILES.weak.poolSize < PROFILES.medium.poolSize &&
     PROFILES.medium.poolSize < PROFILES.strong.poolSize,
     '世界池大小 弱 < 中 < 強');
  [['weak', '弱'], ['medium', '中'], ['strong', '強']].forEach(e => {
    const p = PROFILES[e[0]];
    ok(p.useBeliefWeighting === false, e[1] + '檔的讀牌是關的（實測沒有好處）');
    ok(p.timeBudgetMs > 0 && p.maxPlies > 0, e[1] + '檔的預算參數齊全');
  });
  // 三檔都要能在合理時間內做出合法決策
  const hands = dealAll();
  [['weak', '弱'], ['medium', '中'], ['strong', '強']].forEach(e => {
    const obs = {
      seat: 0, myHand: hands[0].slice(), handSizes: [13, 13, 13, 13], played: [],
      passHistory: [], table: null, tableOwner: 0, turn: 0,
      consecutivePasses: 0, mustInclude: null
    };
    const fast = Object.assign({}, PROFILES[e[0]], { timeBudgetMs: 150 });
    const r = ismctsDecide(obs, fast);
    ok(r.cards !== null && classify(r.cards) !== null,
       e[1] + '檔會做出合法決策');
    ok(r.cards.every(c => hands[0].includes(c)), e[1] + '檔只出自己手上的牌');
  });
}

/* =========================================================
   8. 開局規則
   ========================================================= */
group('首局：持梅花3 者先出');
{
  const hands = dealAll();
  const s = finderOfClubThree(hands);
  ok(hands[s].includes(0), '找出來的座位確實持有梅花3');
}

/* =========================================================
   9. 整局對戰：三個 AI vs 一個啟發式玩家，跑到底不出錯
   ========================================================= */
group('整局對戰（快速設定）');
{
  const fast = { timeBudgetMs: 60, iterationCap: 600, useBeliefWeighting: false,
                 poolSize: 6, c: 1.0, maxPlies: 90 };
  let completed = 0, illegal = 0, plyTotal = 0;
  for (let g = 0; g < 5; g++) {
    const hands = dealAll();
    const st = new GameState(hands.map(h => h.slice()), finderOfClubThree(hands), null, null, 0);
    const played = [];
    const passHistory = [];
    let first = true, plies = 0;
    while (!st.isTerminal() && plies < 300) {
      const seat = st.turn;
      let legal = st.legalMoves();
      if (first) legal = legal.filter(m => m.cards.includes(0));   // 第一手必須含梅花3
      let chosen;
      if (!legal.length) { chosen = null; }
      else if (first) { chosen = legal[0]; }
      else {
        const obs = {
          seat, myHand: st.hands[seat].slice(), handSizes: st.remaining(),
          played: played.slice(), passHistory: passHistory.slice(),
          table: st.table, tableOwner: st.tableOwner, turn: seat,
          consecutivePasses: st.consecutivePasses
        };
        const r = ismctsDecide(obs, fast);
        chosen = r.cards ? classify(r.cards) : null;
        if (r.cards && !legal.some(m => moveKey(m) === moveKey(chosen))) illegal++;
      }
      if (chosen) { played.push(...chosen.cards); }
      else { passHistory.push({ seat, table: st.table }); }
      st.play(chosen);
      first = false; plies++;
    }
    plyTotal += plies;
    if (st.isTerminal()) completed++;
  }
  eq(completed, 5, '5 局完整對戰全部正常結束');
  eq(illegal, 0, 'AI 沒有選出任何不合法的走步');
  console.log('   平均每局 ' + (plyTotal / 5).toFixed(1) + ' 手');
}

/* =========================================================
   收尾
   ========================================================= */
console.log('\n' + '═'.repeat(54));
console.log(`通過 ${pass} 項，失敗 ${fail} 項`);
if (fail) {
  console.log('\n失敗的項目：');
  failures.forEach(f => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('規則層與 AI 層全部通過 ✓');

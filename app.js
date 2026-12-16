"use strict";
// 聴取実験のページ(2026-12-11 の設計。obsidian「2026-11-29_聴取実験の設計」の「12-11 の設計」、docs/decisions.md 3R-16)。
// 静的なページで、回答は Google Apps Script(gas/Code.gs)に送る。2026-12-03 の形から 2026-12-12 に作り直した。
// 流れ:説明と同意 → 音量の調整 → ヘッドホンの確認(Woods et al. 2017)
//   → パート1(設計の「後半」:語による変化)説明 → 練習1ページ → 本番6ページ
//   → パート2(設計の「前半」:再現の近さ。MUSHRA の形)説明 → 練習1ページ → 本番3ページ → アンケート → 送信
// パート1の1ページ:基準 A と B1〜B7。B ごとに語が1つ出て、「A と比べて、B はどれだけ {語} か」に −3〜+3 で答える。
//   B の1本は A と同じ音(隠れた基準)で、その語は同じページの別の B にも出る。同じ語の2本は隣に並べない。
//   A とその B を最後まで再生するまで答えられない。本番の1ページ(無作為)に確認問題(「−2」を選ぶ)を入れる
// パート2の1ページ:参照 R(本物の録音)と、比べる音 1〜8(隠れた参照・アンカー・Stage1・5条件)。「参照にどれだけ近いか」を
//   0〜100 のスライダーで。R とその音を最後まで再生するまで動かせない。スライダーを一度は動かすまで回答にならない
// B・比べる音の並びとページの順は人ごと・ページごとに無作為
// 割り振り:URL の ?g=1〜15 があればそれ、無ければ送り先に順番を聞き、聞けなければ無作為
// 2026-12-15(試しの指摘への対応。docs/changes.md):
//   - 「最後まで」= 聞こえる部分の最後(ピークから AUDIBLE_DB を最後に下回るところ)まで。4秒の終わりの無音を待たずに ✓ が付き、
//     そのあとで止めても聴いたことに数える(無音の間に A を押すと聴き直しになっていた)
//   - ページが裏に回ってブラウザが音の仕組み(AudioContext)を止めても、再生を押したときに再開する(別のページから戻ると音が出なかった)
//   - 基準の音(A・R)の再生ボタンは画面の上に残す(style.css の .ref.sticky)。評価のページで説明をもう一度読める
//   - 画面の文:「音A」「音B1」「参照音R」「音1」と書く。改行を入れる
// 2026-12-16(研究室でもらった文面の指摘への対応。docs/decisions.md 3R-24):画面の文だけを直した(アンケートの4問に「答えたくない」を足した)

const Core = (() => {
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // 並べ替えて、同じ key の2つが隣に来ない並びにする(来たら並べ直す)
  function shuffleNoAdjacent(arr, rnd, key, tries) {
    const n = tries === undefined ? 1000 : tries;
    for (let t = 0; t < n; t++) {
      const a = shuffle(arr, rnd);
      let ok = true;
      for (let i = 1; i < a.length; i++) if (key(a[i]) === key(a[i - 1])) { ok = false; break; }
      if (ok) return a;
    }
    throw new Error("同じ語が隣に来ない並びが見つからない");
  }

  function parseGroup(v, n) {
    if (v === null || v === undefined || v === "") return null;
    const g = Number(v);
    return Number.isInteger(g) && g >= 1 && g <= n ? g : null;
  }

  // 1人分の予定。パート1(main)の本番は割り振りの6ページを無作為な順に、パート2(mushra)の本番は3ページを無作為な順に。
  // 練習は各パート1ページ。order:main は [{file, word}]、mushra は [{file}]
  function buildSchedule(manifest, slot, rnd) {
    const s = manifest.slots[String(slot)];
    if (!s || !s.main || !s.main.length) throw new Error("割り振り " + slot + " が manifest に無い");
    const mkMain = (p, id, practice) => ({
      id, kind: "main", practice, ref: p.ref, check: false,
      order: shuffleNoAdjacent(p.stimuli, rnd, (x) => x.word).map((x) => ({ file: x.file, word: x.word })),
    });
    const mkMushra = (p, id, practice) => ({
      id, kind: "mushra", practice, ref: p.ref, check: false, order: shuffle(p.stimuli, rnd).map((f) => ({ file: f })),
    });
    const practiceMain = [mkMain(manifest.practice.main, "practice_main", true)];
    const main = shuffle(s.main, rnd).map((id) => mkMain(manifest.main_pages[id], id, false));
    const practiceMushra = [mkMushra(manifest.practice.mushra, "practice_mushra", true)];
    const mushra = shuffle(s.mushra, rnd).map((id) => mkMushra(manifest.mushra_pages[id], id, false));
    const checkIndex = Math.floor(rnd() * main.length);
    main[checkIndex].check = true;
    return { practiceMain, main, practiceMushra, mushra, checkIndex };
  }

  // ヘッドホンの確認の6試行(原典の6つの音を1回ずつ、無作為な順に)。correct はいちばん小さい音の位置(1〜3)
  const HC_STIMULI = [["ISO", 2], ["IOS", 3], ["SOI", 1], ["SIO", 1], ["OSI", 2], ["OIS", 3]];
  function hcSchedule(rnd) {
    return shuffle(HC_STIMULI, rnd).map(([n, c]) => ({ file: "hc/antiphase_HC_" + n + ".wav", correct: c, answer: null }));
  }

  function headphoneResult(trials, threshold) {
    const th = threshold === undefined ? 5 : threshold;
    const correct = trials.filter((t) => t.answer === t.correct).length;
    return { correct, n: trials.length, threshold: th, passed: correct >= th };
  }

  function allPages(schedule) {
    return schedule.practiceMain.concat(schedule.main, schedule.practiceMushra, schedule.mushra);
  }

  function filesToLoad(schedule, manifest, hcTrials) {
    const s = new Set([manifest.calibration]);
    for (const p of allPages(schedule)) {
      s.add(p.ref);
      p.order.forEach((x) => s.add(x.file));
    }
    (hcTrials || []).forEach((t) => s.add(t.file));
    return Array.from(s);
  }

  // 聞こえる部分の最後(秒):どのチャンネルでも、ピークから db(dB)を最後に上回るサンプルの終わり。
  // 音の終わりの無音(NSynth の4秒の終わり。valid の刺激で −60 dB 以下が中央値 0.77 秒)を「聴き終わり」に含めないため
  const AUDIBLE_DB = -60;
  function audibleEnd(channels, sampleRate, db) {
    const d = db === undefined ? AUDIBLE_DB : db;
    let peak = 0, n = 0;
    for (const ch of channels) {
      n = Math.max(n, ch.length);
      for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; }
    }
    if (peak === 0) return 0;
    const th = peak * Math.pow(10, d / 20);
    let last = -1;
    for (const ch of channels) {
      for (let i = ch.length - 1; i > last; i--) { if (Math.abs(ch[i]) > th) { last = i; break; } }
    }
    return (last + 1) / sampleRate;
  }

  function label(page, j) {
    return page.kind === "main" ? "音B" + (j + 1) : "音" + (j + 1);
  }

  // ページの状態 st:{refDone, bDone:{file: bool}, ratings:{file: {dir} か {score}}, check}
  function canRate(page, st, file) {
    return !!(st.refDone && st.bDone[file]);
  }

  function missing(page, st) {
    const m = [];
    const field = page.kind === "main" ? "dir" : "score";
    page.order.forEach((x, j) => {
      const r = st.ratings[x.file] || {};
      if (!st.bDone[x.file]) m.push(label(page, j) + " を最後まで再生");
      else if (r[field] === undefined) m.push(label(page, j) + " の回答");
    });
    if (!st.refDone) m.unshift((page.kind === "main" ? "音A" : "参照音R") + " を最後まで再生");
    if (page.check && (st.check === null || st.check === undefined)) m.push("確認のための問い");
    return m;
  }

  function pageComplete(page, st) {
    return missing(page, st).length === 0;
  }

  function pageRecord(page, st, t0, t1) {
    const ratings = page.order.map((x, j) => (page.kind === "main"
      ? { pos: j + 1, file: x.file, word: x.word, dir: st.ratings[x.file].dir, plays: st.plays[x.file] || 0 }
      : { pos: j + 1, file: x.file, score: st.ratings[x.file].score, plays: st.plays[x.file] || 0 }));
    return {
      id: page.id, kind: page.kind, practice: page.practice, ref: page.ref, order: page.order.map((x) => x.file), ratings,
      ref_plays: st.refPlays || 0, check: page.check ? st.check : null, ms: t1 - t0,
    };
  }

  function fmtVal(v) {
    return v > 0 ? "+" + v : v === 0 ? "0" : "−" + (-v);
  }

  return { mulberry32, hashSeed, shuffle, shuffleNoAdjacent, parseGroup, buildSchedule, hcSchedule, headphoneResult,
           allPages, filesToLoad, label, canRate, missing, pageComplete, pageRecord, fmtVal, HC_STIMULI, AUDIBLE_DB, audibleEnd };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Core;

// ======================================================================== ここから下はブラウザだけ
if (typeof window !== "undefined" && typeof document !== "undefined") {
  (function () {
    const CFG = Object.assign({ endpoint: "", headphoneFailAction: "end", nGroups: 15, checkValue: -2,
                                studyTitle: "音色の聴き比べ", minutes: 20 }, window.LISTEN_CONFIG || {});
    const app = document.getElementById("app");
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const nowIso = () => new Date().toISOString();

    // ---------------------------------------------------------------- 音
    const AC = window.AudioContext || window.webkitAudioContext;
    const Player = {
      ctx: null, buffers: new Map(), ends: new Map(), cur: null,
      init() {
        if (!this.ctx) this.ctx = new AC();
        return this.ctx.resume ? this.ctx.resume() : Promise.resolve();
      },
      async load(url) {
        if (this.buffers.has(url)) return;
        const r = await fetch(url, { cache: "force-cache" });
        if (!r.ok) throw new Error(url + " を読めない(" + r.status + ")");
        const ab = await r.arrayBuffer();
        const buf = await new Promise((res, rej) => {
          const p = this.ctx.decodeAudioData(ab, res, rej);
          if (p && p.then) p.then(res, rej);
        });
        const chans = [];
        for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
        this.ends.set(url, Core.audibleEnd(chans, buf.sampleRate));
        this.buffers.set(url, buf);
      },
      // 再生を始める。別の音が鳴っていれば止める。
      // onHeard():聞こえる部分の最後(ends)まで鳴った時点で1回。onEnd(heard):鳴り終わったとき・止めたときに1回。
      // heard は聞こえる部分の最後まで鳴ったか(そこより前で止めた音は「最後まで」に数えない)
      play(url, onEnd, onHeard) {
        this.stop();
        const tok = { src: null, stopped: false, ended: false, heard: false, url, t0: null, timer: null, onEnd };
        tok.markHeard = () => { if (!tok.heard) { tok.heard = true; if (onHeard) onHeard(); } };
        this.cur = tok;
        const start = () => {
          if (tok.stopped) return;                     // 再開を待つ間に止められた
          const ctx = this.ctx;
          const src = ctx.createBufferSource();
          src.buffer = this.buffers.get(url);
          src.connect(ctx.destination);
          tok.src = src;
          src.onended = () => {
            clearTimeout(tok.timer);
            if (this.cur === tok) this.cur = null;
            if (!tok.stopped) tok.markHeard();
            this._finish(tok);
          };
          tok.t0 = ctx.currentTime;
          src.start();
          const endAt = this.ends.get(url);
          const check = () => {                        // 音の時計(currentTime)で、聞こえる部分の最後まで鳴ったかを見る
            if (tok.stopped || tok.heard || endAt === undefined) return;
            const left = endAt - (ctx.currentTime - tok.t0);
            if (left <= 0) tok.markHeard(); else tok.timer = setTimeout(check, Math.max(20, left * 1000));
          };
          check();
        };
        // ページが裏に回ると、ブラウザが音の仕組みを止めることがある(iPhone・Android など)。押したときに再開してから鳴らす
        if (this.ctx.state === "closed") this.ctx = new AC();   // 読み込んだ音(AudioBuffer)は新しい ctx でも使える
        if (this.ctx.state !== "running" && this.ctx.resume) this.ctx.resume().then(start, start);
        else start();
        return tok;
      },
      _finish(tok) {
        if (tok.ended) return;
        tok.ended = true;
        if (tok.onEnd) tok.onEnd(tok.heard);
      },
      stop() {
        if (this.cur) {
          const t = this.cur;
          this.cur = null;
          t.stopped = true;
          clearTimeout(t.timer);
          const endAt = this.ends.get(t.url);
          if (t.src && endAt !== undefined && this.ctx.currentTime - t.t0 >= endAt) t.markHeard();
          if (t.src) { try { t.src.stop(); } catch (e) { this._finish(t); } }
          else this._finish(t);                         // まだ鳴り始めていない(再開を待っている)
        }
      },
    };
    // ページが裏に回ったら止める(戻ったときに鳴りかけの音が残らないように)。戻ったら音の仕組みの再開を試す
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) Player.stop();
      else if (Player.ctx && Player.ctx.state !== "running" && Player.ctx.resume) Player.ctx.resume().catch(() => {});
    });

    // ---------------------------------------------------------------- 状態
    const params = new URLSearchParams(location.search);
    const S = {
      pid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "p" + Date.now().toString(36) + Math.random().toString(36).slice(2),
      status: "started", group: null, assigned_by: null, started_at: nowIso(), finished_at: null,
      ua: navigator.userAgent, screen: [window.screen.width, window.screen.height], manifest_version: null, design: null,
      sample_rate: null, volume_plays: 0, headphone: null, pages: [], survey: null, check_index: null, test_mode: params.has("test"),
    };
    let manifest = null, schedule = null, hcTrials = null, rnd = null;
    let leaving = false;
    window.addEventListener("beforeunload", (e) => {
      if (!leaving && S.status === "started" && S.pages.length > 0) { e.preventDefault(); e.returnValue = ""; }
    });

    function show(html) {
      Player.stop();
      app.innerHTML = html;
      window.scrollTo(0, 0);
    }

    // ---------------------------------------------------------------- 送信
    async function assignGroup() {
      const g = Core.parseGroup(params.get("g"), CFG.nGroups);
      if (g) return [g, "url"];
      if (CFG.endpoint) {
        try {
          const r = await fetch(CFG.endpoint + "?action=assign", { method: "GET" });
          const j = await r.json();
          const g2 = Core.parseGroup(j.group, CFG.nGroups);
          if (g2) return [g2, "server"];
        } catch (e) { /* 聞けなければ無作為 */ }
      }
      return [1 + Math.floor(Math.random() * CFG.nGroups), "random"];
    }

    async function submit() {
      if (!CFG.endpoint) return { ok: false, reason: "送り先が設定されていない(試しのとき)" };
      try {
        const r = await fetch(CFG.endpoint, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(S) });
        const j = await r.json();
        return j && j.ok ? { ok: true } : { ok: false, reason: JSON.stringify(j) };
      } catch (e) {
        return { ok: false, reason: String(e) };
      }
    }

    function downloadLink() {
      const blob = new Blob([JSON.stringify(S, null, 1)], { type: "application/json" });
      return '<a class="dl" download="listening_' + esc(S.pid) + '.json" href="' + URL.createObjectURL(blob) + '">回答のファイルを保存する</a>';
    }

    // ---------------------------------------------------------------- 画面:説明と同意
    function renderIntro() {
      show(`
        <h1>${esc(CFG.studyTitle)}</h1>
        <p>この実験では、シンセサイザーで作った短い音(各4秒)を聴き比べて、音色を評価していただきます。<br>
        所要時間は約${esc(CFG.minutes)}分です。</p>
        <ul>
          <li><b>必ずヘッドホンを使用してください。</b><br>静かな場所で、パソコンからの参加をお願いします。</li>
          <li><b>Chrome・Edge・Safari などのブラウザで開いてください。</b><br>LINE などのアプリの中で開いた場合は、ブラウザで開き直してください。</li>
          <li>最初に音量を調整していただきます。<br>調整した後は、途中で音量を変えないでください。</li>
          <li>実験は2つのパートに分かれています。また最後にアンケートへのご協力をお願いします。<br>正解はありません。感じたままに答えてください。</li>
          <li>実験では英単語(形容詞)が出てきます。意味の分からない英単語があれば、辞書などで調べてかまいません。<br>
            そのときは、このページを閉じたり移動したりせず、別のタブやアプリで調べてください。</li>
          <li>回答は研究の目的にだけ使います。<br>名前やメールアドレスなど、個人を特定できる情報は集めません。</li>
          <li>途中でやめたいときは、ページを閉じてください(その場合、回答は送られません)。</li>
        </ul>
        <label class="box agree"><input type="checkbox" id="agree"><span>上の説明を読み、実験への参加に同意します</span></label>
        <div class="nav"><button id="start" disabled>はじめる</button><span id="msg" class="muted small"></span></div>`);
      const agree = document.getElementById("agree"), start = document.getElementById("start");
      agree.onchange = () => { start.disabled = !agree.checked; };
      start.onclick = async () => {
        start.disabled = true;
        const msg = document.getElementById("msg");
        try {
          await Player.init();
          S.sample_rate = Player.ctx.sampleRate;
          msg.textContent = "準備しています…";
          const r = await fetch("manifest.json", { cache: "no-cache" });
          manifest = await r.json();
          S.manifest_version = manifest.version;
          S.design = manifest.design || null;
          const [g, by] = await assignGroup();
          S.group = g; S.assigned_by = by;
          rnd = Core.mulberry32(Core.hashSeed(S.pid));
          schedule = Core.buildSchedule(manifest, g, rnd);
          S.check_index = schedule.checkIndex;
          hcTrials = Core.hcSchedule(rnd);
          const files = Core.filesToLoad(schedule, manifest, hcTrials);
          let done = 0;
          await Promise.all(files.map((f) => Player.load(f).then(() => { done++; msg.textContent = `音を読み込んでいます… ${done} / ${files.length}`; })));
          renderVolume();
        } catch (e) {
          msg.innerHTML = '<span class="warn">準備に失敗しました。ページを読み込み直してください。(' + esc(e.message || e) + ")</span>";
        }
      };
    }

    // ---------------------------------------------------------------- 画面:音量の調整
    function renderVolume() {
      show(`
        <h1>音量の調整</h1>
        <p>ヘッドホンを着けて、コンピュータの音量を最大の 25% くらいにしてから、下のボタンで音を再生してください。<br>
        音が大きすぎず、また小さすぎず、聴き取りやすくなるように、コンピュータで音量を調整してください(何度でも再生できます)。</p>
        <p><b>調整した後は、実験の終わりまで音量を変えないでください。</b></p>
        <div class="ref"><button class="play" id="cal">▶ 再生</button></div>
        <div class="nav"><button id="next" disabled>次へ</button></div>`);
      const b = document.getElementById("cal"), next = document.getElementById("next");
      b.onclick = () => {
        S.volume_plays++;
        b.classList.add("playing");
        Player.play(manifest.calibration, (full) => { b.classList.remove("playing"); if (full) { b.classList.add("done"); next.disabled = false; } });
      };
      next.onclick = renderHeadphone;
    }

    // ---------------------------------------------------------------- 画面:ヘッドホンの確認(Woods et al. 2017)
    function renderHeadphone() {
      let k = 0;
      const step = () => {
        if (k >= hcTrials.length) return finishHeadphone();
        const t = hcTrials[k];
        show(`
          <h1>ヘッドホンの確認(${k + 1} / ${hcTrials.length})</h1>
          <p>ヘッドホンの確認のため3つの音を聴き比べてもらいます。<br>
          聴き比べは全部で${hcTrials.length}回(3音×${hcTrials.length}回)行います。</p>
          <p><b>(${k + 1}回目)</b> 「再生」を押すと3つの音が順に鳴ります。<b>3つのうち、いちばん小さい(静かな)音</b>はどれですか。</p>
          <p class="muted small">各音は1回ずつしか流れません。集中して聴いてください。</p>
          <div class="hc-trial"><button class="play" id="hcplay">▶ 再生(1回だけ)</button>
            <span class="opts"><button class="secondary" data-a="1" disabled>1つ目</button><button class="secondary" data-a="2" disabled>2つ目</button><button class="secondary" data-a="3" disabled>3つ目</button></span></div>`);
        const pb = document.getElementById("hcplay");
        const opts = app.querySelectorAll(".opts button");
        pb.onclick = () => {
          pb.disabled = true;
          pb.classList.add("playing");
          Player.play(t.file, () => { pb.classList.remove("playing"); opts.forEach((o) => { o.disabled = false; }); });
        };
        opts.forEach((o) => {
          o.onclick = () => { t.answer = Number(o.dataset.a); t.at = nowIso(); k++; step(); };
        });
      };
      step();
    }

    async function finishHeadphone() {
      const res = Core.headphoneResult(hcTrials);
      S.headphone = { trials: hcTrials.map((t) => ({ file: t.file, correct: t.correct, answer: t.answer })), ...res };
      if (!res.passed && CFG.headphoneFailAction === "end") {
        S.status = "screened_out";
        S.finished_at = nowIso();
        leaving = true;
        show(`<h1>ご協力ありがとうございました</h1><p>この実験はヘッドホンでの聴取が必要なため、ここで終了となります。</p><p id="sent" class="muted small">送信しています…</p>`);
        const r = await submit();
        document.getElementById("sent").textContent = r.ok ? "結果を送信しました。このページを閉じてください。" : "このページを閉じてください。";
        return;
      }
      renderMainInstructions();
    }

    // ---------------------------------------------------------------- 共通:ページの再生と進み方
    const TOTAL = () => schedule.main.length + schedule.mushra.length;

    function wirePage(page, st, refresh) {
      const playBtn = (btn, url, onFull) => {
        btn.onclick = () => {
          app.querySelectorAll("button.play.playing").forEach((x) => x.classList.remove("playing"));
          btn.classList.add("playing");
          let marked = false;
          const mark = () => { if (!marked) { marked = true; btn.classList.add("done"); onFull(); refresh(); } };
          Player.play(url, (heard) => {
            btn.classList.remove("playing");
            if (heard) mark();
          }, mark);
        };
      };
      const refBtn = document.getElementById("ref");
      playBtn(refBtn, page.ref, () => { st.refDone = true; });
      refBtn.addEventListener("click", () => { st.refPlays++; });
      app.querySelectorAll("tr[data-j] button.play").forEach((b) => {
        const f = page.order[Number(b.dataset.j)].file;
        playBtn(b, f, () => { st.bDone[f] = true; });
        b.addEventListener("click", () => { st.plays[f] = (st.plays[f] || 0) + 1; });
      });
    }

    function nextAfter(kind, i) {
      const list = schedule[kind];
      if (i + 1 < list.length) return () => renderPage(kind, i + 1);
      return { practiceMain: renderMainStart, main: renderMushraInstructions, practiceMushra: renderMushraStart,
               mushra: renderSurvey }[kind];
    }

    function renderPage(kind, i) {
      const page = schedule[kind][i];
      return page.kind === "main" ? renderMainPage(kind, i, page) : renderMushraPage(kind, i, page);
    }

    function header(kind, i, page) {
      const list = schedule[kind];
      const part = page.kind === "main" ? "パート1" : "パート2";
      const label = page.practice ? `${part} 練習` : `${part} ページ ${i + 1} / ${list.length}`;
      const done = page.practice ? (page.kind === "main" ? 0 : schedule.main.length) : (page.kind === "main" ? i : schedule.main.length + i);
      return `<div class="head"><div><b>${label}</b></div><div class="muted small">全体の進み具合</div></div>
        <div class="progress"><div style="width:${Math.round((done / TOTAL()) * 100)}%"></div></div>`;
    }

    // ---------------------------------------------------------------- パート1(語による変化)
    function scaleHtml(name, left, right, disabled) {
      let h = `<div class="scale${disabled ? " disabled" : ""}" data-name="${name}">`;
      for (let v = -3; v <= 3; v++) {
        h += `<label><input type="radio" name="${name}" value="${v}"${disabled ? " disabled" : ""}>${Core.fmtVal(v)}</label>`;
      }
      return h + `</div><div class="ends"><span>${left}</span><span>変わらない</span><span>${right}</span></div>`;
    }

    function mainNotes() {
      return `<div class="box">
          <p>音B1〜B7の中には、<b>音Aとまったく同じ音</b>が含まれていることがあります。<br>
          音Aとの違いが聞こえないときは <b>0</b> を選んでください。</p>
          <p>形容詞は、<b>音の大きさではなく音色</b>についてお答えください。</p></div>`;
    }

    // パート1のやり方(説明の画面と、評価のページの「説明をもう一度読む」で同じものを出す)
    function mainHowTo() {
      return `
        <p>各ページでは、まず基準の<b>音A</b>を聴いてください。<br>
        続いて<b>音B1〜B7</b>の7つの音を聴き、それぞれ音Aと比べて答えてください。<br>
        音B1〜B7のそれぞれについて、次のように音Aと比較評価する質問文が、英語の形容詞を使って示されます(音B1〜B7で同じ単語が出てくることもあります)。</p>
        <ul><li>「音Aと比べて、音Bはどれだけ <b>〇〇</b> か」<br>−3(かなり逆)〜 0(変わらない)〜 +3(かなり 〇〇)</li></ul>
        ${mainNotes()}
        <ul>
          <li>どの音も、最後まで再生すると答えられるようになります(ボタンに ✓ が付きます)。</li>
          <li>音は何度でも聴き直せます。音Aの再生ボタンは、画面の一番上に配置されたままになっています。</li>
          <li>意味の分からない英単語は、辞書などで調べてかまいません(このページは閉じずに、別のタブやアプリで)。</li>
        </ul>`;
    }

    function helpBox(html) {
      return `<details class="help"><summary>説明をもう一度読む</summary>${html}</details>`;
    }

    function renderMainInstructions() {
      show(`
        <h1>パート1:音色の変化</h1>
        ${mainHowTo()}
        <p>まず<b>練習を1ページ</b>行います(練習の回答は分析に使いません)。</p>
        <div class="nav"><button id="next">練習をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("practiceMain", 0);
    }

    function renderMainStart() {
      show(`
        <h1>パート1 本番</h1>
        <p>練習は以上です。ここから本番の${schedule.main.length}ページです。やり方は練習と同じです。</p>
        ${mainNotes()}
        <div class="nav"><button id="next">本番をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("main", 0);
    }

    function renderMainPage(kind, i, page) {
      const st = { refDone: false, refPlays: 0, bDone: {}, plays: {}, ratings: {}, check: null };
      const t0 = Date.now();
      let rows = "";
      page.order.forEach((x, j) => {
        const w = esc(x.word);
        rows += `<tr data-j="${j}"><td><button class="play" data-j="${j}">▶ 音B${j + 1}</button></td>
          <td class="q">音Aと比べて、音B${j + 1} はどれだけ <span class="word-s">${w}</span> か</td>
          <td>${scaleHtml("dir" + j, "かなり逆", "かなり " + w, true)}</td></tr>`;
      });
      if (page.check) {
        rows += `<tr class="check"><td></td><td class="q">確認のための問いです。この問いでは「${Core.fmtVal(CFG.checkValue)}」を選んでください。</td>
          <td>${scaleHtml("check", "", "", false)}</td></tr>`;
      }
      show(`
        ${header(kind, i, page)}
        ${helpBox(mainHowTo())}
        <div class="ref sticky"><button class="play" id="ref">▶ 音A(基準)</button><span class="muted small">まず音Aを最後まで聴いてください(何度でも聴けます)</span></div>
        <table class="rate">
          <tr><th>音</th><th>問い</th><th>答え(−3〜+3)</th></tr>
          ${rows}
        </table>
        <div class="nav"><button id="next" disabled>次へ</button><span id="hint" class="muted small"></span></div>`);
      const next = document.getElementById("next"), hint = document.getElementById("hint");
      const refresh = () => {
        page.order.forEach((x, j) => {
          const ok = Core.canRate(page, st, x.file);
          app.querySelectorAll(`input[name=dir${j}]`).forEach((y) => { y.disabled = !ok; });
          app.querySelectorAll(`.scale[data-name=dir${j}]`).forEach((y) => y.classList.toggle("disabled", !ok));
        });
        const m = Core.missing(page, st);
        next.disabled = m.length > 0;
        hint.textContent = m.length ? "残り:" + m.slice(0, 3).join("、") + (m.length > 3 ? " ほか" : "") : "";
      };
      wirePage(page, st, refresh);
      page.order.forEach((x, j) => {
        app.querySelectorAll(`input[name=dir${j}]`).forEach((y) => { y.onchange = () => { st.ratings[x.file] = { dir: Number(y.value) }; refresh(); }; });
      });
      app.querySelectorAll("input[name=check]").forEach((y) => { y.onchange = () => { st.check = Number(y.value); refresh(); }; });
      refresh();
      next.onclick = () => {
        if (!Core.pageComplete(page, st)) return;
        S.pages.push(Core.pageRecord(page, st, t0, Date.now()));
        nextAfter(kind, i)();
      };
    }

    // ---------------------------------------------------------------- パート2(再現の近さ。MUSHRA の形)
    const nMushra = () => (schedule.mushra.length ? schedule.mushra[0].order.length : 8);

    function mushraNotes() {
      return `<div class="box">
          <p>音1〜音${nMushra()}の中には、<b>参照音Rとまったく同じ音</b>が含まれています。<br>
          参照音Rと区別できない音には <b>100</b> を付けてください。</p>
          <p>音の大きさではなく、<b>音色や質感がどれだけ近いか</b>で判断してください。<br>
          音どうしを聴き比べながら、点を付け直してかまいません。</p></div>`;
    }

    // パート2のやり方(説明の画面と、評価のページの「説明をもう一度読む」で同じものを出す)
    function mushraHowTo() {
      return `
        <p>各ページでは、まず<b>参照音R</b>(楽器の録音)を聴いてください。<br>
        続いて<b>音1〜音${nMushra()}</b>を聴き、それぞれ<b>参照音Rにどれだけ近いか</b>をスライダーで答えてください。<br>
        0(まったく違う)〜 100(参照音Rと区別できない)の間で選びます。</p>
        ${mushraNotes()}
        <ul>
          <li>どの音も、最後まで再生するとスライダーを動かせるようになります(ボタンに ✓ が付きます)。</li>
          <li>音は何度でも、どの順でも聴けます。参照音Rの再生ボタンは、画面の一番上に配置されたままになっています。</li>
        </ul>`;
    }

    function renderMushraInstructions() {
      show(`
        <h1>パート2:元の録音との近さ</h1>
        <p>パート1は以上です。ここからは、別の実験を行います。</p>
        ${mushraHowTo()}
        <p>まず<b>練習を1ページ</b>行います(練習の回答は分析に使いません)。</p>
        <div class="nav"><button id="next">練習をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("practiceMushra", 0);
    }

    function renderMushraStart() {
      show(`
        <h1>パート2 本番</h1>
        <p>練習は以上です。ここから本番の${schedule.mushra.length}ページです。やり方は練習と同じです。</p>
        ${mushraNotes()}
        <div class="nav"><button id="next">本番をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("mushra", 0);
    }

    function renderMushraPage(kind, i, page) {
      const st = { refDone: false, refPlays: 0, bDone: {}, plays: {}, ratings: {}, check: null };
      const t0 = Date.now();
      let rows = "";
      page.order.forEach((x, j) => {
        rows += `<tr data-j="${j}"><td><button class="play" data-j="${j}">▶ 音${j + 1}</button></td>
          <td class="slider"><input type="range" min="0" max="100" step="1" value="0" data-j="${j}" disabled>
            <div class="ends"><span>0 まったく違う</span><span>50</span><span>100 区別できない</span></div></td>
          <td class="val" id="val${j}">—</td></tr>`;
      });
      show(`
        ${header(kind, i, page)}
        ${helpBox(mushraHowTo())}
        <div class="ref sticky"><button class="play" id="ref">▶ 参照音R</button><span class="muted small">まず参照音Rを最後まで聴いてください(何度でも聴けます)</span></div>
        <table class="rate mushra">
          <tr><th>音</th><th>参照音Rにどれだけ近いか</th><th>点</th></tr>
          ${rows}
        </table>
        <div class="nav"><button id="next" disabled>次へ</button><span id="hint" class="muted small"></span></div>`);
      const next = document.getElementById("next"), hint = document.getElementById("hint");
      const refresh = () => {
        page.order.forEach((x, j) => {
          const ok = Core.canRate(page, st, x.file);
          const y = app.querySelector(`input[type=range][data-j="${j}"]`);
          y.disabled = !ok;
          y.closest("td").classList.toggle("disabled", !ok);
        });
        const m = Core.missing(page, st);
        next.disabled = m.length > 0;
        hint.textContent = m.length ? "残り:" + m.slice(0, 3).join("、") + (m.length > 3 ? " ほか" : "") : "";
      };
      wirePage(page, st, refresh);
      app.querySelectorAll("input[type=range]").forEach((y) => {
        const x = page.order[Number(y.dataset.j)];
        y.oninput = () => {
          st.ratings[x.file] = { score: Number(y.value) };
          document.getElementById("val" + y.dataset.j).textContent = y.value;
          refresh();
        };
      });
      refresh();
      next.onclick = () => {
        if (!Core.pageComplete(page, st)) return;
        S.pages.push(Core.pageRecord(page, st, t0, Date.now()));
        nextAfter(kind, i)();
      };
    }

    // ---------------------------------------------------------------- 画面:アンケート
    const WORDS = ["bright", "harsh", "round", "brilliant", "rough", "soft"];
    function radios(name, opts) {
      return opts.map((o) => `<label><input type="radio" name="${name}" value="${esc(o)}"> ${esc(o)}</label>`).join("");
    }
    function renderSurvey() {
      const fam = WORDS.map((w) => `<fieldset><legend>${w}</legend>${radios("know_" + w, ["よく分かった", "なんとなく分かった", "分からなかった"])}</fieldset>`).join("");
      show(`
        <h1>事後アンケート</h1>
        <p>実験は以上で終了です。ありがとうございました。最後に以下の各設問に答えてください。</p>
        <div class="survey">
          <fieldset><legend>楽器の演奏や歌の経験年数について教えてください(習っていた期間も含む。なければ 0)</legend><input type="number" id="music_years" min="0" max="80" step="1"></fieldset>
          <fieldset><legend>主な楽器(任意)</legend><input type="text" id="instrument"></fieldset>
          <fieldset><legend>シンセサイザー(ソフトウェアを含む)で音を作った経験はありますか</legend>${radios("synth", ["ある", "ない", "答えたくない"])}</fieldset>
          <fieldset><legend>絶対音感がありますか</legend>${radios("absolute_pitch", ["ある", "ない", "わからない", "答えたくない"])}</fieldset>
          <fieldset><legend>音や音程に、色や温度などを感じることがありますか(共感覚)</legend>${radios("synesthesia", ["ある", "ない", "わからない", "答えたくない"])}</fieldset>
          <fieldset><legend>聴覚に問題がありますか</legend>${radios("hearing", ["ある", "ない", "わからない", "答えたくない"])}</fieldset>
          <fieldset><legend>使ったヘッドホン(機種がわかれば。任意)</legend><input type="text" id="headphone_model"></fieldset>
          <h2>次の英単語の意味は、音の説明として分かりましたか</h2>
          ${fam}
          <fieldset><legend>実験中に意味を調べた語があれば、選んでください(いくつでも)</legend>
            ${WORDS.map((w) => `<label><input type="checkbox" name="looked" value="${w}"> ${w}</label>`).join("")}</fieldset>
          <fieldset><legend>気づいたことがあれば、自由にお書きください(任意)</legend><textarea id="comment" rows="4"></textarea></fieldset>
        </div>
        <div class="nav"><button id="send">回答を送信する</button><span id="hint" class="muted small"></span></div>`);
      document.getElementById("send").onclick = async () => {
        const val = (n) => { const x = app.querySelector(`input[name=${n}]:checked`); return x ? x.value : null; };
        const yrs = document.getElementById("music_years").value;
        const sv = {
          music_years: yrs === "" ? null : Number(yrs), instrument: document.getElementById("instrument").value,
          synth: val("synth"), absolute_pitch: val("absolute_pitch"), synesthesia: val("synesthesia"), hearing: val("hearing"),
          headphone_model: document.getElementById("headphone_model").value,
          know: Object.fromEntries(WORDS.map((w) => [w, val("know_" + w)])),
          looked_up: Array.from(app.querySelectorAll("input[name=looked]:checked")).map((x) => x.value),
          comment: document.getElementById("comment").value,
        };
        const need = [["music_years", sv.music_years], ["synth", sv.synth], ["absolute_pitch", sv.absolute_pitch],
                      ["synesthesia", sv.synesthesia], ["hearing", sv.hearing]].concat(WORDS.map((w) => [w, sv.know[w]]));
        const lack = need.filter(([, v]) => v === null || (typeof v === "number" && !Number.isFinite(v)));
        if (lack.length) { document.getElementById("hint").innerHTML = '<span class="warn">答えていない問いがあります</span>'; return; }
        S.survey = sv;
        S.status = "complete";
        S.finished_at = nowIso();
        renderDone();
      };
    }

    // ---------------------------------------------------------------- 画面:送信
    async function renderDone() {
      leaving = true;
      show(`<h1>送信しています…</h1>`);
      const r = await submit();
      if (r.ok) {
        show(`<h1>ご協力ありがとうございました</h1><p>回答を送信しました。このページを閉じてください。</p>`);
      } else {
        show(`<h1>ご協力ありがとうございました</h1>
          <p class="warn">回答を自動で送信できませんでした。</p>
          <p>お手数ですが、下のリンクから回答のファイルを保存し、実験者に送ってください。</p>
          <p>${downloadLink()}</p>
          <div class="nav"><button id="retry" class="secondary">もう一度送信する</button><span class="muted small">${esc(r.reason || "")}</span></div>`);
        const b = document.getElementById("retry");
        if (b) b.onclick = renderDone;
      }
    }

    renderIntro();
  })();
}

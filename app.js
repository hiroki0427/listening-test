"use strict";
// 聴取実験のページ(2026-12-03 の設計。obsidian「2026-11-29_聴取実験の設計」の「12-03 の設計(現行)」、VAE_CLAP_3 の
// docs/decisions.md 2026-12-03(2回目)・(3回目))。静的なページで、回答は Google Apps Script(gas/Code.gs)に送る。
// 流れ:説明と同意 → 音量の調整 → ヘッドホンの確認(Woods et al. 2017)→ 説明 → 練習2ページ → 本番12ページ → アンケート → 送信
// 1ページ:基準 A と B1〜B6(4条件の +Δz・代表の −Δz・隠れた基準。並びは人ごと・ページごとに無作為)。B ごとに2問
//   (向き「A と比べて、どれだけ {語} か」と自然さの変化。どちらも −3〜+3)。A とその B を最後まで再生するまで答えられない
// 本番の1ページ(無作為)に確認問題(「−2」を選ぶ)を入れる
// 割り振り:URL の ?g=1〜9 があればそれ、無ければ送り先に順番を聞き、聞けなければ無作為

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

  function parseGroup(v, n) {
    if (v === null || v === undefined || v === "") return null;
    const g = Number(v);
    return Number.isInteger(g) && g >= 1 && g <= n ? g : null;
  }

  // 1人分の予定:練習(manifest の順)と本番(グループのページを無作為な順に)。B の並びはページごとに無作為。
  function buildSchedule(manifest, group, rnd) {
    const ids = manifest.groups[String(group)];
    if (!ids || !ids.length) throw new Error("グループ " + group + " のページが manifest に無い");
    const mk = (p, id, practice) => ({ id, practice, word: p.word, ref: p.ref, order: shuffle(p.stimuli, rnd), check: false });
    const practice = manifest.practice.map((p, i) => mk(p, "practice" + (i + 1), true));
    const main = shuffle(ids, rnd).map((id) => mk(manifest.pages[id], id, false));
    const checkIndex = Math.floor(rnd() * main.length);
    main[checkIndex].check = true;
    return { practice, main, checkIndex };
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

  function filesToLoad(schedule, manifest, hcTrials) {
    const s = new Set([manifest.calibration]);
    for (const p of schedule.practice.concat(schedule.main)) {
      s.add(p.ref);
      p.order.forEach((f) => s.add(f));
    }
    (hcTrials || []).forEach((t) => s.add(t.file));
    return Array.from(s);
  }

  // ページの状態 st:{refDone, bDone:{file: bool}, ratings:{file: {dir, nat}}, check}
  function canRate(page, st, file) {
    return !!(st.refDone && st.bDone[file]);
  }

  function missing(page, st) {
    const m = [];
    page.order.forEach((f, i) => {
      const r = st.ratings[f] || {};
      if (!st.bDone[f]) m.push("B" + (i + 1) + " を最後まで再生");
      else if (r.dir === undefined || r.nat === undefined) m.push("B" + (i + 1) + " の回答");
    });
    if (!st.refDone) m.unshift("A を最後まで再生");
    if (page.check && (st.check === null || st.check === undefined)) m.push("確認のための問い");
    return m;
  }

  function pageComplete(page, st) {
    return missing(page, st).length === 0;
  }

  function pageRecord(page, st, t0, t1) {
    return {
      id: page.id, practice: page.practice, word: page.word, order: page.order.slice(), ref: page.ref,
      ratings: page.order.map((f, i) => ({ pos: i + 1, file: f, dir: st.ratings[f].dir, nat: st.ratings[f].nat, plays: st.plays[f] || 0 })),
      ref_plays: st.refPlays || 0, check: page.check ? st.check : null, ms: t1 - t0,
    };
  }

  function fmtVal(v) {
    return v > 0 ? "+" + v : v === 0 ? "0" : "−" + (-v);
  }

  return { mulberry32, hashSeed, shuffle, parseGroup, buildSchedule, hcSchedule, headphoneResult, filesToLoad, canRate,
           missing, pageComplete, pageRecord, fmtVal, HC_STIMULI };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Core;

// ======================================================================== ここから下はブラウザだけ
if (typeof window !== "undefined" && typeof document !== "undefined") {
  (function () {
    const CFG = Object.assign({ endpoint: "", headphoneFailAction: "end", nGroups: 9, checkValue: -2,
                                studyTitle: "音色の聴き比べ", minutes: 15 }, window.LISTEN_CONFIG || {});
    const app = document.getElementById("app");
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const nowIso = () => new Date().toISOString();

    // ---------------------------------------------------------------- 音
    const Player = {
      ctx: null, buffers: new Map(), cur: null,
      init() {
        if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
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
        this.buffers.set(url, buf);
      },
      // 再生を始める。別の音が鳴っていれば止める(止めた音は「最後まで」に数えない)。onEnd(最後まで鳴ったか)
      play(url, onEnd) {
        this.stop();
        const src = this.ctx.createBufferSource();
        src.buffer = this.buffers.get(url);
        src.connect(this.ctx.destination);
        const tok = { src, stopped: false, url };
        src.onended = () => {
          if (this.cur === tok) this.cur = null;
          if (onEnd) onEnd(!tok.stopped);
        };
        this.cur = tok;
        src.start();
        return tok;
      },
      stop() {
        if (this.cur) {
          const t = this.cur;
          this.cur = null;
          t.stopped = true;
          try { t.src.stop(); } catch (e) { /* 終わっている */ }
        }
      },
    };

    // ---------------------------------------------------------------- 状態
    const params = new URLSearchParams(location.search);
    const S = {
      pid: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "p" + Date.now().toString(36) + Math.random().toString(36).slice(2),
      status: "started", group: null, assigned_by: null, started_at: nowIso(), finished_at: null,
      ua: navigator.userAgent, screen: [window.screen.width, window.screen.height], manifest_version: null,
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
        <p>この実験では、シンセサイザーで作った短い音(各4秒)を聴き比べて、音色の変化を評価していただきます。所要時間は約${esc(CFG.minutes)}分です。</p>
        <ul>
          <li><b>必ずヘッドホンを使用してください。</b>静かな場所で、パソコンからの参加をお願いします。</li>
          <li>最初に音量を調整していただきます。調整した後は、途中で音量を変えないでください。</li>
          <li>正解はありません。感じたままに答えてください。</li>
          <li>意味の分からない英単語があれば、辞書などで調べてかまいません。</li>
          <li>回答は研究の目的にだけ使います。名前やメールアドレスなど、個人を特定できる情報は集めません。</li>
          <li>途中でやめたいときは、ページを閉じてください(その場合、回答は送られません)。</li>
        </ul>
        <label class="box"><input type="checkbox" id="agree"> 上の説明を読み、実験への参加に同意します</label>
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
        <p>ヘッドホンを着けて、コンピュータの音量を最大の 25% くらいにしてから、下のボタンで音を再生してください。
        聴きやすい大きさになるように、コンピュータの音量を調整してください(何度でも再生できます)。</p>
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
          <p>3つの音が順に鳴ります。<b>3つのうち、いちばん小さい(静かな)音</b>はどれですか。</p>
          <p class="muted small">各問の音は1回しか再生できません。集中して聴いてください。</p>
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
      renderInstructions();
    }

    // ---------------------------------------------------------------- 画面:説明
    function scaleDesc(word) {
      return `<ul>
        <li>問1「A と比べて、どれだけ <b>${esc(word)}</b> か」:−3(かなり逆)〜 0(変わらない)〜 +3(かなり ${esc(word)})</li>
        <li>問2「A と比べて、音の自然さは」:−3(かなり不自然になった)〜 0(変わらない)〜 +3(かなり自然になった)</li></ul>`;
    }

    function renderInstructions() {
      show(`
        <h1>評価のしかた</h1>
        <p>各ページでは、まず基準の音 <b>A</b> を聴いてください。続いて <b>B1〜B6</b> の6つの音を聴き、それぞれ A と比べて2つの問いに答えてください。
        ページごとに1つの英単語が示されます(下の「〇〇」)。</p>
        ${scaleDesc("〇〇")}
        <div class="box">
          <p>B の中には、<b>A とまったく同じ音</b>が含まれていることがあります。A との違いが聞こえないときは <b>0</b> を選んでください。</p>
          <p>形容詞は、<b>音の大きさではなく音色</b>についてお答えください。</p>
        </div>
        <p>どの音も、最後まで再生すると答えられるようになります。音は何度でも聴き直せます。意味の分からない英単語は、辞書などで調べてかまいません。</p>
        <p>まず<b>練習を${schedule.practice.length}ページ</b>行います(練習の回答は分析に使いません)。</p>
        <div class="nav"><button id="next">練習をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("practice", 0);
    }

    // ---------------------------------------------------------------- 画面:評価のページ
    const NAT_NOTE = "「自然さ」は、生の楽器らしさではありません。シンセサイザーの音として実際にありそうかどうかで判断してください。" +
      "荒い音や歪んだ音でも、それ自体は不自然とみなさないでください。雑音、音割れ、途切れなどの破綻があれば、不自然と判断してください。";

    function scaleHtml(name, left, right, disabled) {
      let h = `<div class="scale${disabled ? " disabled" : ""}" data-name="${name}">`;
      for (let v = -3; v <= 3; v++) {
        h += `<label><input type="radio" name="${name}" value="${v}"${disabled ? " disabled" : ""}>${Core.fmtVal(v)}</label>`;
      }
      return h + `</div><div class="ends"><span>${left}</span><span>変わらない</span><span>${right}</span></div>`;
    }

    function renderPage(kind, i) {
      const list = kind === "practice" ? schedule.practice : schedule.main;
      const page = list[i];
      const st = { refDone: false, refPlays: 0, bDone: {}, plays: {}, ratings: {}, check: null };
      const t0 = Date.now();
      const label = kind === "practice" ? `練習 ${i + 1} / ${list.length}` : `ページ ${i + 1} / ${list.length}`;
      const pct = kind === "practice" ? 0 : Math.round((i / list.length) * 100);
      const w = esc(page.word);
      let rows = "";
      page.order.forEach((f, j) => {
        rows += `<tr data-f="${esc(f)}"><td><button class="play" data-f="${esc(f)}">▶ B${j + 1}</button></td>
          <td>${scaleHtml("dir" + j, "かなり逆", "かなり " + w, true)}</td>
          <td>${scaleHtml("nat" + j, "かなり不自然に", "かなり自然に", true)}</td></tr>`;
      });
      if (page.check) {
        rows += `<tr class="check"><td class="q" colspan="2">確認のための問いです。この問いでは「${Core.fmtVal(CFG.checkValue)}」を選んでください。</td>
          <td>${scaleHtml("check", "", "", false)}</td></tr>`;
      }
      show(`
        <div class="head"><div><b>${label}</b></div><div class="muted small">A を聴いてから、B1〜B6 を A と比べてください</div></div>
        <div class="progress"><div style="width:${pct}%"></div></div>
        <p>語:<span class="word">${w}</span></p>
        <div class="ref"><button class="play" id="ref">▶ 元の音 A</button><span class="muted small">まず A を最後まで聴いてください(何度でも聴けます)</span></div>
        <table class="rate">
          <tr><th>音</th><th>問1 A と比べて、どれだけ <b>${w}</b> か</th><th>問2 A と比べて、音の自然さは</th></tr>
          ${rows}
        </table>
        <div class="box small">${NAT_NOTE}</div>
        <div class="nav"><button id="next" disabled>次へ</button><span id="hint" class="muted small"></span></div>`);

      const next = document.getElementById("next"), hint = document.getElementById("hint");
      const refresh = () => {
        page.order.forEach((f, j) => {
          const ok = Core.canRate(page, st, f);
          app.querySelectorAll(`input[name=dir${j}], input[name=nat${j}]`).forEach((x) => { x.disabled = !ok; });
          app.querySelectorAll(`.scale[data-name=dir${j}], .scale[data-name=nat${j}]`).forEach((x) => x.classList.toggle("disabled", !ok));
        });
        const m = Core.missing(page, st);
        next.disabled = m.length > 0;
        hint.textContent = m.length ? "残り:" + m.slice(0, 3).join("、") + (m.length > 3 ? " ほか" : "") : "";
      };
      const playBtn = (btn, url, onFull) => {
        btn.onclick = () => {
          app.querySelectorAll("button.play.playing").forEach((x) => x.classList.remove("playing"));
          btn.classList.add("playing");
          Player.play(url, (full) => {
            btn.classList.remove("playing");
            if (full) { btn.classList.add("done"); onFull(); refresh(); }
          });
        };
      };
      const refBtn = document.getElementById("ref");
      playBtn(refBtn, page.ref, () => { st.refDone = true; });
      refBtn.addEventListener("click", () => { st.refPlays++; });
      app.querySelectorAll("tr[data-f] button.play").forEach((b) => {
        const f = b.dataset.f;
        playBtn(b, f, () => { st.bDone[f] = true; });
        b.addEventListener("click", () => { st.plays[f] = (st.plays[f] || 0) + 1; });
      });
      page.order.forEach((f, j) => {
        app.querySelectorAll(`input[name=dir${j}]`).forEach((x) => { x.onchange = () => { (st.ratings[f] = st.ratings[f] || {}).dir = Number(x.value); refresh(); }; });
        app.querySelectorAll(`input[name=nat${j}]`).forEach((x) => { x.onchange = () => { (st.ratings[f] = st.ratings[f] || {}).nat = Number(x.value); refresh(); }; });
      });
      app.querySelectorAll("input[name=check]").forEach((x) => { x.onchange = () => { st.check = Number(x.value); refresh(); }; });
      refresh();
      next.onclick = () => {
        if (!Core.pageComplete(page, st)) return;
        S.pages.push(Core.pageRecord(page, st, t0, Date.now()));
        if (i + 1 < list.length) renderPage(kind, i + 1);
        else if (kind === "practice") renderMainIntro();
        else renderSurvey();
      };
    }

    function renderMainIntro() {
      show(`
        <h1>本番</h1>
        <p>練習は以上です。ここから本番の${schedule.main.length}ページです。やり方は練習と同じです。</p>
        ${scaleDesc("〇〇")}
        <div class="box"><p>B の中には、A とまったく同じ音が含まれていることがあります。A との違いが聞こえないときは 0 を選んでください。</p>
        <p>形容詞は、音の大きさではなく音色についてお答えください。</p></div>
        <div class="nav"><button id="next">本番をはじめる</button></div>`);
      document.getElementById("next").onclick = () => renderPage("main", 0);
    }

    // ---------------------------------------------------------------- 画面:アンケート
    const WORDS = ["bright", "harsh", "round", "brilliant", "rough", "soft"];
    function radios(name, opts) {
      return opts.map((o) => `<label><input type="radio" name="${name}" value="${esc(o)}"> ${esc(o)}</label>`).join("");
    }
    function renderSurvey() {
      const fam = WORDS.map((w) => `<fieldset><legend>${w}</legend>${radios("know_" + w, ["よく分かった", "なんとなく分かった", "分からなかった"])}</fieldset>`).join("");
      show(`
        <h1>最後のアンケート</h1>
        <div class="survey">
          <fieldset><legend>楽器の演奏や歌の経験は何年ですか(習っていた期間も含む。なければ 0)</legend><input type="number" id="music_years" min="0" max="80" step="1"></fieldset>
          <fieldset><legend>主な楽器(任意)</legend><input type="text" id="instrument"></fieldset>
          <fieldset><legend>シンセサイザー(ソフトウェアを含む)で音を作った経験はありますか</legend>${radios("synth", ["ある", "ない"])}</fieldset>
          <fieldset><legend>絶対音感がありますか</legend>${radios("absolute_pitch", ["ある", "ない", "わからない"])}</fieldset>
          <fieldset><legend>音や音程に、色や温度などを感じることがありますか(共感覚)</legend>${radios("synesthesia", ["ある", "ない", "わからない"])}</fieldset>
          <fieldset><legend>聴覚に問題がありますか</legend>${radios("hearing", ["ある", "ない", "わからない"])}</fieldset>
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

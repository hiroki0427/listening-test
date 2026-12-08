// 実験のページの設定。秘密の値は入れない(このファイルは公開される)。
window.LISTEN_CONFIG = {
  // 回答の送り先:Google Apps Script のウェブアプリの URL(gas/Code.gs をデプロイしたあとに入れる)。
  // 空のときは送らず、最後に回答のファイルを保存してもらう(手元での試し用)
  endpoint: "https://script.google.com/macros/s/AKfycbwx24E9mQ53e2DVAUgAjqvrjZrTUXEdr-Mt9XzVaUKX2g9zQ8BpvCbi6uNYFYax2gWnLg/exec",
  // ヘッドホンの確認(Woods et al. 2017、6試行で5問以上の正解が合格)に通らなかったとき:
  //   "end"      … そこで終える(原典の実装の推奨)。確認の結果だけを送る
  //   "continue" … 記録だけして続ける(分析で除くかを後で決める)
  headphoneFailAction: "end",
  nGroups: 9,            // 輪の割り振りのグループの数(manifest.json の groups と同じ)
  checkValue: -2,        // 確認問題で選んでもらう値(12-03 決定)
  studyTitle: "シンセサイザーの音色の聴き比べ",
  minutes: 15,
};

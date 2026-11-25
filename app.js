// くるりん GIF（GIF ループツールのブラウザ版）
// ステップ2：スマホ向けの画面の骨組み
//   動画を選ぶ・プレビュー・指で動かすシークバー・［始点］［終点］・1F（1フレーム）送り・範囲の再生
// ステップ3：往復ループの GIF を作る・画面で再生する・保存する
// ステップ4：切り抜き（出力比率を選ぶと枠が出る。枠は指で動かし、四隅で大きさを変える）
// ステップ5：再生スピード・fps・横幅をボタンで選ぶ／1回だけ再生して止まる GIF
// ステップ6：貼り付け先を選ぶと、大きさの上限に収まるまで横幅 → fps の順に下げて作り直す（X の枚数・縦横の決まりも守る）
// ステップ7：スマホ向けに軽くする（再生しながら絵を写す・色の番号で覚えて使う場所を4分の1に・先に大きさを見積もる・進み具合とやめるボタン）
"use strict";

const $ = (id) => document.getElementById(id);
const video = $("video");

const state = {
  file: null,
  url: null,          // 動画を見せるための一時的なアドレス
  duration: 0,        // 動画の長さ（秒）
  fps: 30,            // 1秒あたりの絵の枚数
  fpsGuessed: false,  // fps を動画から調べられたか（調べられないときは 30 とみなす）
  start: 0,           // 始点（秒）
  end: 0,             // 終点（秒）
  pos: 0,             // いまの位置（秒）
  seeking: false,     // 動画が位置を動かしている途中か
  pendingTime: null,  // 動かしている途中に来た「次に動かしたい位置」（最後の1つだけ覚える）
  dragging: false,
  playing: false,
};

const EPS = 0.001;  // フレームの境目ちょうどを指すと前の絵になることがあるので、ほんの少し後ろを指す

// ---------- 動画を選ぶ ----------
$("pick").onclick = () => $("file").click();
$("repick").onclick = () => $("file").click();
$("file").onchange = (e) => {
  const f = e.target.files[0];
  if (f) loadVideo(f);
  e.target.value = "";  // 同じ動画をもう一度選んでも読み込むように
};

function waitEvent(el, okName) {
  return new Promise((resolve, reject) => {
    const ok = () => { done(); resolve(); };
    const ng = () => { done(); reject(new Error("error")); };
    function done() { el.removeEventListener(okName, ok); el.removeEventListener("error", ng); }
    el.addEventListener(okName, ok);
    el.addEventListener("error", ng);
  });
}

async function loadVideo(file) {
  pause();
  $("result").classList.remove("show");  // 前の動画で作った GIF は隠す
  $("rangeMsg").textContent = "";
  setStatus("動画を読み込んでいます…");
  if (state.url) URL.revokeObjectURL(state.url);
  state.file = file;
  state.url = URL.createObjectURL(file);
  video.src = state.url;
  try {
    await waitEvent(video, "loadeddata");
  } catch {
    setStatus("この動画は読み込めませんでした。MP4 などの動画を選んでください");
    return;
  }
  if (!isFinite(video.duration) || video.duration <= 0) {
    setStatus("動画の長さが分かりませんでした。別の動画を選んでください");
    return;
  }
  state.duration = video.duration;
  // fps を調べる前に、動画を画面に見せておく（見えていない動画は、絵の切り替わりの合図が来ないため）
  document.body.classList.add("loaded");
  window.scrollTo(0, 0);
  const guess = await guessFps();
  state.fps = guess.fps;
  state.fpsGuessed = guess.guessed;
  state.start = 0;
  state.end = snap(Math.min(state.duration, 3));  // はじめは最初の3秒（短い動画は全部）
  const size = (file.size / 1e6).toFixed(1);
  const fpsText = state.fpsGuessed ? `${formatFps(state.fps)}fps` : "fps は分からないため 30 とみなしています";
  $("fileInfo").textContent = `${file.name}（${size}MB・${state.duration.toFixed(1)}秒・${fpsText}）`;
  seekTo(0);
  updateRange();
  resetCrop();  // 選んでいる比率のまま、新しい動画の真ん中に枠を置き直す
  setStatus("［始点］［終点］で GIF にする範囲を決めてください");
}

// ---------- fps を調べる ----------
// ブラウザには「この動画は何 fps か」を直接知る方法がないため、
// 音を消して少しだけ再生し、絵が切り替わった時刻の間隔から計算する
function guessFps() {
  if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) {
    return Promise.resolve({ fps: 30, guessed: false });
  }
  return new Promise((resolve) => {
    const times = [];
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      video.pause();
      const diffs = [];
      for (let i = 1; i < times.length; i++) {
        const d = times[i] - times[i - 1];
        if (d > 0) diffs.push(d);
      }
      if (diffs.length < 3) return resolve({ fps: 30, guessed: false });
      // 処理が追いつかず絵が飛んだ間隔が混ざっても大丈夫なように、真ん中の値を使う
      diffs.sort((a, b) => a - b);
      resolve({ fps: snapFps(1 / diffs[Math.floor(diffs.length / 2)]), guessed: true });
    };
    const onFrame = (now, meta) => {
      times.push(meta.mediaTime);
      if (times.length >= 12) finish();
      else video.requestVideoFrameCallback(onFrame);
    };
    const timer = setTimeout(finish, 1500);
    video.requestVideoFrameCallback(onFrame);
    video.play().catch(finish);
  });
}

// 計算した値を、よく使われる fps のうち近いものにそろえる
function snapFps(raw) {
  const common = [15, 23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
  let best = common[0];
  for (const c of common) if (Math.abs(c - raw) < Math.abs(best - raw)) best = c;
  return Math.abs(best - raw) / raw < 0.05 ? best : Math.round(raw);
}

function formatFps(fps) {
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(2);
}

// ---------- 時刻とフレーム ----------
const frameOf = (t) => Math.floor(t * state.fps + 1e-6);
const lastFrame = () => Math.max(0, Math.ceil(state.duration * state.fps - 1e-6) - 1);
const timeOfFrame = (f) => Math.min(Math.max(f, 0), lastFrame()) / state.fps;
const snap = (t) => timeOfFrame(frameOf(t));

// 動画編集ソフトと同じ「時:分:秒:フレーム」で表す
function timecode(t) {
  const sec = Math.floor(t + 1e-6);
  const ff = Math.floor((t - sec) * state.fps + 1e-6);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}:${pad(ff)}`;
}

// ---------- 位置を動かす ----------
// 指で動かしている間は位置のお願いが何十回も来るので、
// 動画が動いている途中は「最後のお願い」だけを覚えておき、終わったらそこへ動かす
function seekTo(t) {
  state.pos = snap(t);
  drawSeek();
  if (state.seeking) { state.pendingTime = state.pos; return; }
  state.seeking = true;
  video.currentTime = state.pos + EPS;
}

video.addEventListener("seeked", () => {
  if (state.pendingTime !== null && !state.playing) {
    const t = state.pendingTime;
    state.pendingTime = null;
    video.currentTime = t + EPS;
  } else {
    state.pendingTime = null;
    state.seeking = false;
  }
});

function stepFrame(n) {
  pause();
  seekTo(timeOfFrame(frameOf(state.pos) + n));
}

$("prevFrame").onclick = () => stepFrame(-1);
$("nextFrame").onclick = () => stepFrame(1);

// 0.5秒・1秒ずつ動かす（動画のはし（最初と最後の絵）で止まる）
function stepSeconds(sec) {
  pause();
  seekTo(timeOfFrame(frameOf(state.pos) + Math.round(sec * state.fps)));
}
$("back1s").onclick = () => stepSeconds(-1);
$("back05s").onclick = () => stepSeconds(-0.5);
$("fwd05s").onclick = () => stepSeconds(0.5);
$("fwd1s").onclick = () => stepSeconds(1);
$("goStart").onclick = () => { pause(); seekTo(state.start); };
$("goEnd").onclick = () => { pause(); seekTo(state.end); };

// ---------- シークバー ----------
const seek = $("seek");

function xToTime(clientX) {
  const r = seek.getBoundingClientRect();
  const ratio = Math.min(Math.max((clientX - r.left) / r.width, 0), 1);
  return ratio * state.duration;
}

seek.addEventListener("pointerdown", (e) => {
  if (!state.duration) return;
  // パソコンのマウスでは、押したまま動かすと文字選びや「つかんで運ぶ」動きが始まり、
  // つまみが途中で止まってしまう。ブラウザのいつもの動きを止めて、つまみだけを動かす
  e.preventDefault();
  pause();
  state.dragging = true;
  seek.classList.add("dragging");
  seek.setPointerCapture(e.pointerId);  // 指がバーの外に出ても動かし続けられるように
  seekTo(xToTime(e.clientX));
});
seek.addEventListener("pointermove", (e) => {
  if (state.dragging) seekTo(xToTime(e.clientX));
});
const endDrag = () => { state.dragging = false; seek.classList.remove("dragging"); };
seek.addEventListener("pointerup", endDrag);
seek.addEventListener("pointercancel", endDrag);
seek.addEventListener("lostpointercapture", endDrag);

const pct = (t) => `${(state.duration ? t / state.duration : 0) * 100}%`;

function drawSeek() {
  $("knob").style.left = pct(state.pos);
  $("time").textContent = timecode(state.pos);
}

// ---------- 始点・終点 ----------
// 始点を終点より後ろに置いたときは、範囲の長さを保ったまま終点もついてくる（動画の最後で止める）
$("setStart").onclick = () => {
  pause();
  const pos = state.pos;
  if (pos >= state.end) {
    const len = state.end - state.start;
    const newEnd = Math.min(snap(pos + len), timeOfFrame(lastFrame()));
    if (newEnd <= pos) {
      setRangeMsg("動画の最後の絵は始点にできません。少し前に戻してください");
      return;
    }
    state.start = pos;
    state.end = newEnd;
    updateRange();
    setRangeMsg("始点を決めました（終点もいっしょに動かしました）");
    return;
  }
  state.start = pos;
  updateRange();
  setRangeMsg("始点を決めました");
};

// 終点を始点より前に置いたときは、範囲の長さを保ったまま始点もついてくる（動画の最初で止める）
$("setEnd").onclick = () => {
  pause();
  const pos = state.pos;
  if (pos <= state.start) {
    const len = state.end - state.start;
    const newStart = Math.max(snap(pos - len), 0);
    if (newStart >= pos) {
      setRangeMsg("動画の最初の絵は終点にできません。少し先へ進めてください");
      return;
    }
    state.start = newStart;
    state.end = pos;
    updateRange();
    setRangeMsg("終点を決めました（始点もいっしょに動かしました）");
    return;
  }
  state.end = pos;
  updateRange();
  setRangeMsg("終点を決めました");
};

// 始点・終点の案内は、ボタンのすぐ下に出す（画面のいちばん下だと気づきにくいため）
function setRangeMsg(text) {
  $("rangeMsg").textContent = text;
}

function updateRange() {
  $("range").style.left = pct(state.start);
  $("range").style.width = `calc(${pct(state.end)} - ${pct(state.start)})`;
  $("startLine").style.left = pct(state.start);
  $("endLine").style.left = pct(state.end);
  $("startTime").textContent = timecode(state.start);
  $("endTime").textContent = timecode(state.end);
  $("length").textContent = `${(state.end - state.start).toFixed(2)}秒`;
  updateEstimate();
}

// ---------- 範囲の再生 ----------
// ▶ を押すと、始点から終点までをくり返し再生する（できあがりの雰囲気を見るため）
$("play").onclick = () => (state.playing ? pause() : play());

function play() {
  if (!state.duration) return;
  state.pendingTime = null;
  if (state.pos < state.start || state.pos >= state.end) {
    video.currentTime = state.start + EPS;
  }
  state.playing = true;
  $("play").textContent = "⏸";
  video.play().catch(() => pause());
  requestAnimationFrame(followPlayback);
}

function followPlayback() {
  if (!state.playing) return;
  if (video.currentTime >= state.end + 1 / state.fps) {
    video.currentTime = state.start + EPS;
  }
  state.pos = Math.min(video.currentTime, state.end);
  drawSeek();
  requestAnimationFrame(followPlayback);
}

function pause() {
  if (!state.playing) return;
  state.playing = false;
  video.pause();
  $("play").textContent = "▶";
  seekTo(Math.min(video.currentTime, state.end));  // 止めた場所をフレームの頭にそろえる
}

function setStatus(text) {
  $("status").textContent = text;
}

// ---------- 切り抜き ----------
// 枠の位置と大きさは「元の動画の画素」で覚えておく。画面の大きさが変わっても、ずれないようにするため
const RATIOS = { "none": null, "1:1": 1, "16:9": 16 / 9, "9:16": 9 / 16, "4:3": 4 / 3, "3:4": 3 / 4 };
let ratio = null;   // 横÷縦。null は「元のまま」
let crop = null;    // { x, y, w, h }（元の動画の画素）
let cropDrag = null;

for (const b of $("ratioRow").querySelectorAll("button")) {
  b.onclick = () => {
    for (const other of $("ratioRow").querySelectorAll("button")) other.classList.toggle("on", other === b);
    ratio = RATIOS[b.dataset.r];
    resetCrop();
  };
}

// 選んだ比率で入るいちばん大きな枠を、動画の真ん中に置く
function resetCrop() {
  const VW = video.videoWidth, VH = video.videoHeight;
  if (!ratio || !VW) {
    crop = null;
  } else {
    const w = VW / VH > ratio ? VH * ratio : VW;
    const h = w / ratio;
    crop = { x: (VW - w) / 2, y: (VH - h) / 2, w, h };
  }
  drawCrop();
}

// 動画は枠いっぱいに「はみ出さず」表示しているので、実際に絵が出ている場所と倍率を計算する
function viewGeometry() {
  const view = $("view");
  const VW = video.videoWidth, VH = video.videoHeight;
  const scale = Math.min(view.clientWidth / VW, view.clientHeight / VH);
  return {
    scale,
    left: (view.clientWidth - VW * scale) / 2,
    top: (view.clientHeight - VH * scale) / 2,
  };
}

function drawCrop() {
  const layer = $("cropLayer");
  layer.classList.toggle("show", !!crop);
  $("cropInfo").textContent = crop ? `${Math.round(crop.w)}×${Math.round(crop.h)}` : "";
  if (!crop) return;
  const g = viewGeometry();
  Object.assign(layer.style, {
    left: `${g.left}px`, top: `${g.top}px`,
    width: `${video.videoWidth * g.scale}px`, height: `${video.videoHeight * g.scale}px`,
  });
  Object.assign($("cropBox").style, {
    left: `${crop.x * g.scale}px`, top: `${crop.y * g.scale}px`,
    width: `${crop.w * g.scale}px`, height: `${crop.h * g.scale}px`,
  });
}

window.addEventListener("resize", drawCrop);  // スマホを横にしたときなど

// 指の位置を「元の動画の画素」に直す
function toVideoPx(e) {
  const r = $("cropLayer").getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / r.width * video.videoWidth,
    y: (e.clientY - r.top) / r.height * video.videoHeight,
  };
}

const cropBox = $("cropBox");
cropBox.addEventListener("pointerdown", (e) => {
  if (!crop || busy) return;
  e.preventDefault();
  const p = toVideoPx(e);
  const c = e.target.dataset.c;
  if (c) {
    // 四隅：つかんだ角の反対側の角を動かさずに、大きさを変える
    const sx = c.includes("l") ? -1 : 1;
    const sy = c.includes("t") ? -1 : 1;
    cropDrag = {
      mode: "resize", sx, sy,
      ax: sx > 0 ? crop.x : crop.x + crop.w,
      ay: sy > 0 ? crop.y : crop.y + crop.h,
    };
  } else {
    cropDrag = { mode: "move", ox: p.x - crop.x, oy: p.y - crop.y };
  }
  cropBox.setPointerCapture(e.pointerId);
});

cropBox.addEventListener("pointermove", (e) => {
  if (!cropDrag) return;
  const VW = video.videoWidth, VH = video.videoHeight;
  const p = toVideoPx(e);
  if (cropDrag.mode === "move") {
    crop.x = Math.min(Math.max(p.x - cropDrag.ox, 0), VW - crop.w);
    crop.y = Math.min(Math.max(p.y - cropDrag.oy, 0), VH - crop.h);
  } else {
    const { ax, ay, sx, sy } = cropDrag;
    const availW = sx > 0 ? VW - ax : ax;            // 動かす向きに、あと何画素あるか
    const availH = sy > 0 ? VH - ay : ay;
    const maxW = Math.min(availW, availH * ratio);   // 比率を保ったまま入るいちばん大きな幅
    // 小さくなりすぎて指で触れなくならないように、画面の上で 80px より小さくしない
    const minW = Math.min(maxW, Math.max(48, 80 / viewGeometry().scale));
    const dx = Math.max(0, (p.x - ax) * sx);
    const dy = Math.max(0, (p.y - ay) * sy);
    const w = Math.min(Math.max(dx, dy * ratio, minW), maxW);  // 指が遠い方の向きに合わせる
    const h = w / ratio;
    crop = { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
  }
  drawCrop();
});

const endCropDrag = () => { cropDrag = null; };
cropBox.addEventListener("pointerup", endCropDrag);
cropBox.addEventListener("pointercancel", endCropDrag);

// ---------- 設定（再生スピード・fps・横幅・貼り付け先） ----------
const settings = { speed: 1, fps: 15, width: 480, target: "none" };

// 貼り付け先ごとの決まり。mb：大きさの上限、maxFrames：絵の枚数の上限、maxW・maxH：縦横の上限
// 数字は 2026年11月に調べたもの（exe 版の gif_loop.py と同じ）。
//   X：公式のヘルプと開発者向けの説明に「GIF は 15MB」「1280×1080・350枚まで」
//   X スマホ 5MB：公式では確かめられず、ほかの会社のページにあった数字。安全のための目安
//   Discord：公式のヘルプに「無料 20MB・Nitro Basic 50MB」
//   LINE：公式の説明で上限が見つからず、ほかの会社のまとめにあった 20MB を目安にしている
const TARGETS = {
  none: { label: "上限なし" },
  x: { label: "X", mb: 15, maxFrames: 350, maxW: 1280, maxH: 1080 },
  xMobile: { label: "X スマホ", mb: 5, maxFrames: 350, maxW: 1280, maxH: 1080 },
  discord: { label: "Discord 無料", mb: 20 },
  nitroBasic: { label: "Discord (Nitro Basic)", mb: 50 },
  line: { label: "LINE（目安）", mb: 20 },
};
const BYTES_PER_MB = 1000 * 1000;  // 1MB を 1,000,000 バイトとして数える（1,048,576 より小さいので、安全側）
const MIN_AUTO_WIDTH = 160;        // 自動で横幅を下げるとき、これより小さくはしない
const MIN_AUTO_FPS = 5;            // 自動で fps を下げるとき、これより小さくはしない
const MAX_TRIES = 8;               // 作り直す回数の上限

for (const row of document.querySelectorAll(".setting-row")) {
  for (const b of row.querySelectorAll("button")) {
    b.onclick = () => {
      for (const other of row.querySelectorAll("button")) other.classList.toggle("on", other === b);
      const v = b.dataset.v;
      settings[row.dataset.key] = isNaN(Number(v)) ? v : Number(v);
      if (row.dataset.key === "speed") showSpeed();
      updateEstimate();
    };
  }
}

// 再生スピードの細かいスライダー。ボタンと同じ値になったら、そのボタンも光らせる
const speedRange = $("speedRange");
function showSpeed() {
  speedRange.value = settings.speed;
  $("speedValue").textContent = `${settings.speed.toFixed(2)}倍`;
  for (const b of document.querySelectorAll('[data-key="speed"] button')) {
    b.classList.toggle("on", Number(b.dataset.v) === settings.speed);
  }
}
speedRange.addEventListener("input", () => {
  settings.speed = Math.round(Number(speedRange.value) * 100) / 100;
  showSpeed();
  updateEstimate();
});

// 1回分（往復しない）で使う絵の枚数。スピードを上げると、同じ範囲でも短くなる
const framesFor = (fps, speed) => Math.max(1, Math.round((state.end - state.start) / speed * fps));
const pingpongCount = (n) => (n > 2 ? n * 2 - 2 : n);

// 作る前に、できあがりの長さと枚数の目安を出す
function updateEstimate() {
  if (!state.duration) return;
  const n = framesFor(settings.fps, settings.speed);
  const p = pingpongCount(n);
  let text = `できる GIF：往復 ${(p / settings.fps).toFixed(1)}秒・${p}枚／片道 ${(n / settings.fps).toFixed(1)}秒・${n}枚`;
  // 動画のすぐ下の1行も、同じ計算で書きかえる
  $("nowRange").textContent = `${(state.end - state.start).toFixed(2)}秒`;
  $("nowLoop").textContent = `${(p / settings.fps).toFixed(1)}秒`;
  $("nowOnce").textContent = `${(n / settings.fps).toFixed(1)}秒`;
  const t = TARGETS[settings.target];
  if (t.maxFrames && p > t.maxFrames) text += `（${t.label} は ${t.maxFrames}枚までなので、fps を下げて作ります）`;
  $("estimate").textContent = text;
}

// X の「350枚まで」に合わせて、作る前に fps を下げる（exe 版の apply_platform_rules と同じ考え方）
function applyFrameRule(opt, target, once, notes) {
  if (!target.maxFrames) return;
  const seconds = (state.end - state.start) / opt.speed;  // GIF の順再生ぶんの長さ
  const parts = once ? 1 : 2;                             // 往復なら、順再生と逆再生の2つぶん
  const best = Math.floor(target.maxFrames / (parts * seconds));
  if (best < 1) {
    throw new Error(`範囲が長すぎて、絵の枚数を ${target.maxFrames} 枚までに収められません。範囲を短くするか、再生スピードを上げてください`);
  }
  if (opt.fps > best) {
    notes.push(`絵の枚数を ${target.maxFrames} 枚までにするため、fps を ${opt.fps} → ${best} に下げました`);
    opt.fps = best;
  }
}

// ---------- GIF を作る ----------
// GIF を作る部品（gifenc・MIT ライセンス）。配信サービス jsDelivr から読み込む
const GIFENC_URL = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js";
let gifenc = null;
let busy = false;
let resultUrl = null;
let resultOnce = false;

$("make").onclick = () => makeGif(false);
$("makeOnce").onclick = () => makeGif(true);

// ---------- 途中でやめる・進み具合 ----------
let cancelRequested = false;
class Cancelled extends Error {}
function checkCancel() {
  if (cancelRequested) throw new Cancelled("やめました");
}
$("cancel").onclick = () => {
  cancelRequested = true;
  $("cancel").disabled = true;
  $("progressText").textContent = "やめています…";
};

// 作る作業は3つに分けて、進み具合（0〜1）を出す：準備（色選び・見積もり）→ 絵の取り出し → GIF に書く
const PHASE = { prepare: [0, 0.08], grab: [0.08, 0.85], write: [0.85, 1] };
let progressT0 = 0;
function setProgress(phase, ratio, text) {
  const [a, b] = PHASE[phase];
  const r = Math.min(1, Math.max(0, a + (b - a) * ratio));
  $("progressBar").style.width = `${(r * 100).toFixed(1)}%`;
  const elapsed = (performance.now() - progressT0) / 1000;
  // ここまでの速さから、残りの時間を計算する（始めのうちは当てにならないので出さない）
  const rest = r > 0.1 && elapsed > 1 ? `・あと約 ${Math.max(1, Math.round(elapsed / r - elapsed))} 秒` : "";
  $("progressText").textContent = `${text}（${Math.round(r * 100)}%${rest}）`;
}

// once が true のときは、逆再生をつながず、1回だけ再生して最後の絵で止まる GIF を作る
async function makeGif(once) {
  if (busy || !state.file) return;
  pause();
  cancelRequested = false;
  setBusy(true, once);
  progressT0 = performance.now();
  setProgress("prepare", 0, "準備しています");
  const t0 = performance.now();
  // 絵の取り出しにも、プレビューの動画を使う。
  // 取り出し専用の動画を別に作ると、Android の Chrome では位置を動かした合図が来ず、止まってしまうことがあったため
  const helper = video;
  try {
    if (!gifenc) {
      setProgress("prepare", 0, "GIF を作る部品を読み込んでいます");
      try {
        gifenc = await import(GIFENC_URL);
      } catch {
        throw new Error("GIF を作る部品を読み込めませんでした。インターネットにつながっているか確かめてください");
      }
    }
    const opt = { ...settings };  // 作っている途中で設定が変わっても混ざらないように、写しを使う
    const target = TARGETS[opt.target];
    const notes = [];
    applyFrameRule(opt, target, once, notes);
    const plan = makePlan(helper, opt, target, notes);
    // 1. 数枚だけ先に取り出して、色を決め、GIF の大きさを見積もる
    const samples = await grabSamples(helper, plan);
    const all = new Uint8ClampedArray(samples.length * plan.w * plan.h * 4);
    samples.forEach((f, i) => all.set(f, i * plan.w * plan.h * 4));
    plan.palette = gifenc.quantize(all, 256);
    if (target.mb) await estimateFit(plan, samples, target, once);
    // 2. 全部の絵を取り出す（取り出したらすぐ色の番号に置きかえて、使う場所を4分の1にする）
    const frames = await grabAll(helper, plan);
    // 3. GIF に書く。見積もりが外れて上限を超えたときだけ、作り直す
    const made = await writeWithinLimit(frames, plan, target, once);
    if (made.w !== plan.firstW || made.fps !== plan.firstFps) {
      const changed = [];  // 変えたものだけを書く
      if (made.w !== plan.firstW) changed.push(`横幅 ${plan.firstW} → ${made.w}`);
      if (made.fps !== plan.firstFps) changed.push(`fps ${plan.firstFps} → ${made.fps}`);
      notes.push(`${target.mb}MB に収めるため、${changed.join("、")} にしました${made.attempt > 1 ? "（見積もりより大きかったため、作り直しました）" : ""}`);
    }
    const seconds = (performance.now() - t0) / 1000;
    showResult(made, seconds, opt, once, notes);
    setStatus("できました。下の「保存する」でスマホに保存できます");
  } catch (e) {
    if (e instanceof Cancelled) {
      setStatus("GIF を作るのをやめました");
    } else {
      console.error(e);
      $("result").classList.remove("show");  // 前に作った GIF が残っていると、今回のものとまちがえやすいので隠す
      setStatus(e.message || "GIF を作れませんでした");
    }
  } finally {
    video.pause();
    video.playbackRate = 1;
    seekTo(state.pos);  // プレビューを、作る前の位置に戻す
    setBusy(false, once);
  }
}

function setBusy(on, once) {
  busy = on;
  document.body.classList.toggle("busy", on);  // 作っている間は、シークバーと切り抜き枠も触れないようにする
  for (const id of ["make", "makeOnce", "repick", "setStart", "setEnd", "play", "prevFrame", "nextFrame",
                    "back1s", "back05s", "fwd05s", "fwd1s", "goStart", "goEnd"]) {
    $(id).disabled = on;
  }
  for (const b of document.querySelectorAll(".ratio-row button")) b.disabled = on;
  $("make").textContent = on && !once ? "作っています…" : "往復 GIF を作る";
  $("makeOnce").textContent = on && once ? "作っています…" : "往復しない GIF を作る";
  $("progressArea").classList.toggle("show", on);
  $("cancel").disabled = !on;
  // 画面の外に出た動画は、絵の切り替わりの合図が来ない。動画と進み具合が見えるよう、いちばん上へ戻す
  if (on) window.scrollTo({ top: 0, behavior: "smooth" });
}

// 偶数に切り下げる（切り上げると、元より 1〜2 画素大きくなってしまうため）
const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
const nextTick = () => new Promise((r) => setTimeout(r, 0));  // 画面の文字を書きかえる時間をつくる

// 動画の位置を t 秒に動かし、動き終わるのを待つ。
// 合図が来ないまま止まってしまわないよう、10 秒待っても来なければ、案内を出してやめる
const SEEK_TIMEOUT_MS = 10000;
function seekVideo(v, t) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      v.removeEventListener("seeked", done);
      reject(new Error("動画の位置を動かせませんでした。ページを開き直すか、動画を選び直してみてください"));
    }, SEEK_TIMEOUT_MS);
    function done() {
      clearTimeout(timer);
      resolve();
    }
    v.addEventListener("seeked", done, { once: true });
    v.currentTime = t;
  });
}

// 切り抜く場所と、GIF の縦横・fps を決める
function makePlan(v, opt, target, notes) {
  // 切り抜く場所（元の動画の画素）。枠がないときは全体
  const src = crop
    ? { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) }
    : { x: 0, y: 0, w: v.videoWidth, h: v.videoHeight };
  let w = even(Math.min(opt.width, src.w));  // 元より大きくはしない
  // X の「1280×1080 まで」：縦長に切り抜いて高さが超えるときは、横幅を下げる
  if (target.maxW && target.maxH) {
    const first = w;
    while (w > MIN_AUTO_WIDTH && (w > target.maxW || even(w * src.h / src.w) > target.maxH)) w -= 2;
    if (w !== first) notes.push(`大きさを ${target.maxW}×${target.maxH} までにするため、横幅を ${first} → ${w} に下げました`);
  }
  const plan = { src, w, h: even(w * src.h / src.w), fps: opt.fps, speed: opt.speed, start: state.start, end: state.end };
  plan.firstW = plan.w;
  plan.firstFps = plan.fps;
  return plan;
}

// 始点から 1/fps 秒ずつ（再生スピードが2倍なら 2/fps 秒ずつ）進んだ時刻の一覧
function frameTimes(plan) {
  const count = Math.max(1, Math.round((plan.end - plan.start) / plan.speed * plan.fps));
  const times = [];
  for (let i = 0; i < count; i++) times.push(plan.start + i * plan.speed / plan.fps + EPS);
  return times;
}

const SAMPLE_COUNT = 8;  // 色選びと見積もりに使う絵の枚数

// 範囲の中から、間をあけて数枚だけ取り出す（色はそのまま）
async function grabSamples(v, plan) {
  const times = frameTimes(plan);
  const n = Math.min(SAMPLE_COUNT, times.length);
  const canvas = document.createElement("canvas");
  canvas.width = plan.w;
  canvas.height = plan.h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const out = [];
  for (let k = 0; k < n; k++) {
    checkCancel();
    setProgress("prepare", k / n, "色を選ぶための絵を取り出しています");
    const i = n === 1 ? 0 : Math.round(k * (times.length - 1) / (n - 1));
    await seekVideo(v, times[i]);
    ctx.drawImage(v, plan.src.x, plan.src.y, plan.src.w, plan.src.h, 0, 0, plan.w, plan.h);
    out.push(ctx.getImageData(0, 0, plan.w, plan.h).data);
  }
  return out;
}

// 色そのままの絵を、横幅 w・高さ h に縮める
function scaleRgba(frames, fw, fh, w, h) {
  if (w === fw && h === fh) return frames;
  const s = document.createElement("canvas");
  s.width = fw;
  s.height = fh;
  const sctx = s.getContext("2d", { willReadFrequently: true });
  const d = document.createElement("canvas");
  d.width = w;
  d.height = h;
  const dctx = d.getContext("2d", { willReadFrequently: true });
  dctx.imageSmoothingQuality = "high";
  return frames.map((f) => {
    sctx.putImageData(new ImageData(new Uint8ClampedArray(f), fw, fh), 0, 0);
    dctx.clearRect(0, 0, w, h);
    dctx.drawImage(s, 0, 0, w, h);
    return dctx.getImageData(0, 0, w, h).data;
  });
}

// 先に取り出した数枚を GIF にしてみて、全部の大きさを見積もる。
// gifenc は1枚ずつ別々に縮めて書くので、「1枚あたりの大きさ × 枚数」でほぼ決まる
function estimateSize(samples, plan, w, h, fps, once) {
  const { GIFEncoder, applyPalette } = gifenc;
  const scaled = scaleRgba(samples, plan.w, plan.h, w, h);
  const gif = GIFEncoder();
  for (const f of scaled) gif.writeFrame(applyPalette(f, plan.palette), w, h, { palette: plan.palette, delay: 100 });
  gif.finish();
  const n = frameTimes({ ...plan, fps }).length;
  const total = once ? n : pingpongCount(n);
  return gif.bytes().length / scaled.length * total;
}

// 見積もりが上限を超えるときは、取り出す前に横幅 → fps の順に下げておく（作り直しを減らすため）
const ESTIMATE_MARGIN = 0.95;  // 見積もりは少し外れることがあるので、上限の 95% に収める
async function estimateFit(plan, samples, target, once) {
  const limit = target.mb * BYTES_PER_MB * ESTIMATE_MARGIN;
  let w = plan.w, h = plan.h, fps = plan.fps;
  let est = 0;
  for (let k = 0; k < MAX_TRIES; k++) {
    checkCancel();
    setProgress("prepare", 1, `${target.mb}MB に収まるか見積もっています`);
    await nextTick();
    est = estimateSize(samples, plan, w, h, fps, once);
    if (est <= limit) {
      plan.w = w;
      plan.h = h;
      plan.fps = fps;
      return;
    }
    // GIF の大きさは、だいたい「横幅×高さ」に比例するので、上限との比の平方根をかけて下げる
    if (w > MIN_AUTO_WIDTH) {
      w = Math.max(MIN_AUTO_WIDTH, even(w * Math.sqrt(limit / est)));
      h = even(w * plan.src.h / plan.src.w);
    } else if (fps > MIN_AUTO_FPS) {  // 横幅を下げきったら、fps を下げる
      fps = Math.max(MIN_AUTO_FPS, Math.floor(fps * 0.75));
    } else {
      break;
    }
  }
  // 下げきっても収まらない見込み：絵を全部取り出す前に知らせる（待たせないため）
  throw new Error(`横幅 ${w}・${fps}fps まで下げても、${target.mb}MB に収まらない見込みです（見積もり ${(est / BYTES_PER_MB).toFixed(2)}MB）。範囲を短くしてみてください`);
}

// 全部の絵を取り出して、色の番号に置きかえる。
//   A. まず、プレビューの動画を流しながら、絵が切り替わるたびに写す（1枚ずつ時刻を合わせるより速い）
//   B. 写しそこねた絵だけ、時刻を合わせて取り出す
async function grabAll(helper, plan) {
  const times = frameTimes(plan);
  const frames = new Array(times.length).fill(null);
  const canvas = document.createElement("canvas");
  canvas.width = plan.w;
  canvas.height = plan.h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const grabNow = (v) => {
    ctx.drawImage(v, plan.src.x, plan.src.y, plan.src.w, plan.src.h, 0, 0, plan.w, plan.h);
    return gifenc.applyPalette(ctx.getImageData(0, 0, plan.w, plan.h).data, plan.palette);
  };
  let done = 0;
  const report = () => setProgress("grab", done / times.length, `絵を取り出しています（${done} / ${times.length}）`);
  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    done = await captureByPlaying(times, frames, grabNow, plan, report);
  }
  plan.capturedByPlaying = done;  // 試すときに確かめられるよう、再生しながら写せた枚数を残す
  for (let i = 0; i < times.length; i++) {
    if (frames[i]) continue;
    checkCancel();
    await seekVideo(helper, times[i]);
    frames[i] = grabNow(helper);
    done++;
    report();
  }
  return frames;
}

// プレビューの動画を流しながら、絵が切り替わるたびに写す。写せた枚数を返す。
// 絵の切り替わりの合図が 0.5 秒来なければ（このブラウザでは使えない、動画が画面の外にある、など）やめて、残りは B に任せる
function captureByPlaying(times, frames, grabNow, plan, report) {
  return new Promise(async (resolve) => {
    const v = video;
    const frameDur = 1 / state.fps;
    const TOL = 0.0005;
    let next = 0, got = 0, handle = 0, timer = 0, finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (handle) v.cancelVideoFrameCallback(handle);
      v.pause();
      resolve(got);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(stop, 500);
    };
    let playStart = 0;
    const onFrame = (now, meta) => {
      handle = 0;
      if (finished) return;
      if (cancelRequested) return stop();
      const m = meta.mediaTime;  // いま見えている絵の時刻
      // この絵より前の時刻は、写しそこねた（あとで B で取り出す）
      while (next < times.length && times[next] < m - TOL) next++;
      // この絵が見えている間の時刻は、すべてこの絵を使う（スロー再生のときは同じ絵が続く）
      let img = null;
      while (next < times.length && times[next] < m + frameDur - TOL) {
        if (!img) img = grabNow(v);
        frames[next] = img;
        next++;
        got++;
      }
      report(got);
      if (next >= times.length) return stop();
      // 1秒流しても、通り過ぎた絵の3割も写せていないなら、見切って B に任せる
      // （最後まで流すと、そのぶん待たせるだけになるため）
      if (performance.now() - playStart > 1000 && got < next * 0.3) return stop();
      arm();
      handle = v.requestVideoFrameCallback(onFrame);
    };
    // 範囲の1枚前から流し始めて、始点の絵の切り替わりも受け取れるようにする
    await seekVideo(v, Math.max(0, times[0] - frameDur));
    if (cancelRequested) return stop();
    v.playbackRate = Math.min(2, Math.max(1, plan.speed));  // 2倍スピードのときは、2倍で流して早く終える
    handle = v.requestVideoFrameCallback(onFrame);
    arm();
    playStart = performance.now();
    v.play().catch(stop);
  });
}

// 色の番号の絵を、横幅 w・fps に合わせる（見積もりが外れて作り直すときだけ使う）
function resampleIndexed(frames, plan, w, h, fps) {
  const n = Math.max(1, Math.round(frames.length * fps / plan.fps));
  const picked = [];
  for (let i = 0; i < n; i++) picked.push(frames[Math.min(frames.length - 1, Math.round(i * plan.fps / fps))]);
  if (w === plan.w) return picked;
  // 色の番号 → 色そのもの に戻してから縮め、また色の番号に置きかえる
  const lut = new Uint32Array(plan.palette.length);
  plan.palette.forEach(([r, g, b], i) => { lut[i] = (255 << 24 | b << 16 | g << 8 | r) >>> 0; });
  const rgba = picked.map((f) => {
    const out = new Uint32Array(f.length);
    for (let p = 0; p < f.length; p++) out[p] = lut[f[p]];
    return new Uint8ClampedArray(out.buffer);
  });
  return scaleRgba(rgba, plan.w, plan.h, w, h).map((f) => gifenc.applyPalette(f, plan.palette));
}

// GIF に書く。上限を超えたら、横幅 → fps の順に下げて作り直す
async function writeWithinLimit(frames, plan, target, once) {
  const limit = target.mb ? target.mb * BYTES_PER_MB : Infinity;
  let w = plan.w, h = plan.h, fps = plan.fps, cur = frames, size = 0;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const bytes = await writeGif(cur, w, h, fps, plan.palette, once, attempt);
    size = bytes.length;
    if (size <= limit) return { bytes, w, h, fps, count: cur.length, attempt };
    if (w > MIN_AUTO_WIDTH) {
      w = Math.max(MIN_AUTO_WIDTH, even(w * Math.sqrt(limit / size) * 0.9));
      h = even(w * plan.src.h / plan.src.w);
    } else if (fps > MIN_AUTO_FPS) {
      fps = Math.max(MIN_AUTO_FPS, Math.floor(fps * 0.75));
    } else {
      break;
    }
    setProgress("write", 0, `${target.mb}MB を超えたので、作り直しています（横幅 ${w}・${fps}fps）`);
    await nextTick();
    cur = resampleIndexed(frames, plan, w, h, fps);
  }
  throw new Error(`横幅 ${w}・${fps}fps まで下げても、${target.mb}MB に収まりませんでした（${(size / BYTES_PER_MB).toFixed(2)}MB）。範囲を短くしてみてください`);
}

// 色の番号の絵を、GIF に書く（往復、または1回だけ）
async function writeGif(indexed, w, h, fps, palette, once, attempt) {
  // 往復：順再生 ＋ 逆再生。折り返しで同じ絵が2回続かないよう、逆再生の最初と最後の1枚を外す
  const order = indexed.map((_, i) => i);
  if (!once) for (let i = indexed.length - 2; i >= 1; i--) order.push(i);
  // GIF の絵の表示時間は 1/100 秒単位でしか書けない（30fps の 33.3ms は書けない）。
  // そこで 3・3・4 のように散らして、平均がちょうど 1/fps 秒になるようにする
  const cs = (k) => Math.round(k * 100 / fps);
  const gif = gifenc.GIFEncoder();
  const label = attempt > 1 ? `GIF に書いています（${attempt} 回目）` : "GIF に書いています";
  for (let k = 0; k < order.length; k++) {
    if (k % 10 === 0) {
      checkCancel();
      setProgress("write", k / order.length, label);
      await nextTick();
    }
    gif.writeFrame(indexed[order[k]], w, h, {
      palette,
      delay: (cs(k + 1) - cs(k)) * 10,
      repeat: once ? -1 : 0,  // -1：くり返しの印を書かない（1回だけ再生）、0：ずっとくり返す
    });
  }
  gif.finish();
  return gif.bytes();
}

// 4. 画面で再生して、保存できるようにする
function showResult(made, seconds, opt, once, notes) {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  const blob = new Blob([made.bytes], { type: "image/gif" });
  resultUrl = URL.createObjectURL(blob);
  resultOnce = once;
  setResultImage();
  const total = once ? made.count : pingpongCount(made.count);
  const kind = once ? "片道（絵を押すともう一度再生）" : "往復ループ";
  $("resultInfo").textContent =
    `${kind}・${(blob.size / BYTES_PER_MB).toFixed(2)}MB・${made.w}×${made.h}・${made.fps}fps・${opt.speed.toFixed(2).replace(/\.?0+$/, "")}倍・${total}枚（作る時間 ${seconds.toFixed(1)}秒）`;
  $("resultNote").textContent = notes.join("／");
  const base = state.file.name.replace(/\.[^.]+$/, "");
  $("save").href = resultUrl;
  $("save").download = `${base}_${once ? "once" : "loop"}.gif`;
  $("result").classList.add("show");
  $("result").scrollIntoView({ behavior: "smooth", block: "start" });
}

// 1回だけの GIF は、一度止まると同じ絵のままなので、絵を作り直して最初から再生する
function setResultImage() {
  const old = $("resultImg");
  const img = old.cloneNode(false);
  img.src = resultUrl;
  img.onclick = () => { if (resultOnce) setResultImage(); };
  img.style.cursor = resultOnce ? "pointer" : "";
  old.replaceWith(img);
}

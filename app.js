const video = document.getElementById("video");
const overlay = document.getElementById("overlay");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d", { alpha: true });

const btnShot = document.getElementById("btnShot");
const btnReset = document.getElementById("btnReset");
const btnCopy = document.getElementById("btnCopy");
const btnFlip = document.getElementById("btnFlip");
const downloadLink = document.getElementById("downloadLink");

let facingMode = "environment"; // "user" or "environment"
let stream = null;

const bearImg = new Image();
bearImg.src = "./bear.png";
awaitImage(bearImg);

function awaitImage(img) {
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(true);
    img.onerror = reject;
  });
}

function drawVideoCover(ctx, video, dx, dy, dWidth, dHeight) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  // object-fit: cover と同じく、出力領域を埋める倍率を選ぶ
  const scale = Math.max(dWidth / vw, dHeight / vh);

  const sw = dWidth / scale;   // ソース側で切り出す幅
  const sh = dHeight / scale;  // ソース側で切り出す高さ
  const sx = (vw - sw) / 2;    // 中央寄せで切り出す
  const sy = (vh - sh) / 2;

  ctx.drawImage(video, sx, sy, sw, sh, dx, dy, dWidth, dHeight);
}

// くまちゃんの状態（画面座標系）
const state = {
  x: 0, y: 0,
  scale: 0.45,
  rot: 0, // radians
};

function resetState() {
  state.x = canvas.width / 2;
  state.y = canvas.height / 2;
  state.scale = Math.min(canvas.width, canvas.height) / 800; // 端末に合わせる
  state.rot = 0;
}

function resize() {
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  canvas.width = Math.floor(overlay.clientWidth * dpr);
  canvas.height = Math.floor(overlay.clientHeight * dpr);
  ctx.setTransform(1,0,0,1,0,0);
  ctx.scale(dpr, dpr);
  resetState();
  drawOverlay();
}
window.addEventListener("resize", resize);

async function startCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());

  // iOS Safariは playsinline が重要。HTTPS必須。
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
}

function drawOverlay() {
  const w = overlay.clientWidth;
  const h = overlay.clientHeight;
  ctx.clearRect(0, 0, w, h);

  // くま描画（中心=state.x,state.y）
  ctx.save();
  ctx.translate(state.x, state.y);
  ctx.rotate(state.rot);
  ctx.scale(state.scale, state.scale);

  // PNGの原点を中心に
  const iw = bearImg.width;
  const ih = bearImg.height;
  ctx.drawImage(bearImg, -iw/2, -ih/2, iw, ih);

  ctx.restore();
}

// ---- ジェスチャ：Pointer Events（移動/ピンチ/回転） ----
const pointers = new Map();
let gestureStart = null;

overlay.addEventListener("pointerdown", (e) => {
  overlay.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    gestureStart = {
      type: "drag",
      x0: e.clientX, y0: e.clientY,
      sx: state.x, sy: state.y,
    };
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    gestureStart = makePinchStart(pts);
  }
});

overlay.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 1 && gestureStart?.type === "drag") {
    const dx = e.clientX - gestureStart.x0;
    const dy = e.clientY - gestureStart.y0;
    state.x = gestureStart.sx + dx;
    state.y = gestureStart.sy + dy;
    drawOverlay();
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    const now = makePinchNow(pts);
    if (!gestureStart || gestureStart.type !== "pinch") {
      gestureStart = makePinchStart(pts);
      return;
    }
    // スケール
    state.scale = gestureStart.sScale * (now.dist / gestureStart.dist);
    // 回転
    state.rot = gestureStart.sRot + (now.ang - gestureStart.ang);
    // 中心移動（2点中心）
    state.x = gestureStart.sx + (now.cx - gestureStart.cx);
    state.y = gestureStart.sy + (now.cy - gestureStart.cy);

    drawOverlay();
  }
});

overlay.addEventListener("pointerup", (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size === 1) {
    // 2本指→1本指に戻ったらドラッグに切替
    const [pt] = pointers.values();
    gestureStart = { type:"drag", x0: pt.x, y0: pt.y, sx: state.x, sy: state.y };
  } else {
    gestureStart = null;
  }
});
overlay.addEventListener("pointercancel", (e) => {
  pointers.clear();
  gestureStart = null;
});

function makePinchStart(pts) {
  const a = pts[0], b = pts[1];
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  return {
    type: "pinch",
    cx, cy,
    dist: Math.hypot(dx, dy),
    ang: Math.atan2(dy, dx),
    sScale: state.scale,
    sRot: state.rot,
    sx: state.x,
    sy: state.y,
  };
}
function makePinchNow(pts) {
  const a = pts[0], b = pts[1];
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  return {
    cx, cy,
    dist: Math.hypot(dx, dy),
    ang: Math.atan2(dy, dx),
  };
}

// ---- 撮影：videoフレーム + くま を1枚に合成 ----
btnShot.addEventListener("click", async () => {
  // 合成用キャンバス（出力用）は「表示サイズ」に合わせる
  const outW = overlay.clientWidth;
  const outH = overlay.clientHeight;

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const octx = out.getContext("2d");

  // 1) videoを描画
  drawVideoCover(octx, video, 0, 0, outW, outH);

  // 2) くまを同じ変換で描画（表示dprとは別なので、座標はCSSピクセルでOK）
  octx.save();
  octx.translate(state.x, state.y);
  octx.rotate(state.rot);
  octx.scale(state.scale, state.scale);
  octx.drawImage(bearImg, -bearImg.width/2, -bearImg.height/2);
  octx.restore();

  // 3) 焼き込み（拡散導線）—必要なら有効化
  const tag = "#バーチャルくまちゃん";
  const urlText = "example.com/cam";
  octx.save();
  octx.font = "bold 14px system-ui";
  octx.fillStyle = "rgba(255,255,255,0.9)";
  octx.strokeStyle = "rgba(0,0,0,0.6)";
  octx.lineWidth = 4;
  octx.strokeText(tag, 12, outH - 16);
  octx.fillText(tag, 12, outH - 16);
  octx.strokeText(urlText, 12, outH - 36);
  octx.fillText(urlText, 12, outH - 36);
  octx.restore();

  // 4) ダウンロード
  const blob = await new Promise(res => out.toBlob(res, "image/png", 0.92));
  const url = URL.createObjectURL(blob);
  downloadLink.href = url;
  downloadLink.download = "bear.png";
  downloadLink.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

btnReset.addEventListener("click", () => { resetState(); drawOverlay(); });

btnCopy.addEventListener("click", async () => {
  const text = `バーチャルくまちゃん捕獲🐻📸 みんなも→ example.com/cam #バーチャルくまちゃん`;
  try {
    await navigator.clipboard.writeText(text);
    alert("投稿文をコピーしました");
  } catch {
    // iOS等で失敗する場合のフォールバック
    prompt("コピーできない場合は手動でコピーしてください", text);
  }
});

btnFlip.addEventListener("click", async () => {
  facingMode = (facingMode === "environment") ? "user" : "environment";
  await startCamera();
});

// 起動
(async function boot() {
  await bearImg.decode?.().catch(()=>{});
  await startCamera();
  resize();
})();


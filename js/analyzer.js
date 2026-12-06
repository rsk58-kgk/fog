/**
 * js/analyzer.js
 * - Pointer Events対応 4点ROI指定UI（マウス / タッチ / Apple Pencil）
 * - バウンディングボックス + 内外判定による高速RGB・輝度計測
 * - 動画の自動シーク解析 & 定期/急変前後スナップショット自動撮影
 */

import { formatTime } from './media.js';

/**
 * object-fit: contain された <video> が Canvas 内のどこに描画されているか（CSSピクセル基準）を計算する
 * @param {number} boxWidth
 * @param {number} boxHeight
 * @param {number} videoWidth
 * @param {number} videoHeight
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function getVideoDisplayRect(boxWidth, boxHeight, videoWidth, videoHeight) {
  if (!boxWidth || !boxHeight || !videoWidth || !videoHeight) {
    return { x: 0, y: 0, width: boxWidth || 1, height: boxHeight || 1 };
  }

  const boxRatio = boxWidth / boxHeight;
  const videoRatio = videoWidth / videoHeight;

  let width;
  let height;
  if (videoRatio > boxRatio) {
    width = boxWidth;
    height = boxWidth / videoRatio;
  } else {
    height = boxHeight;
    width = boxHeight * videoRatio;
  }

  return {
    x: (boxWidth - width) / 2,
    y: (boxHeight - height) / 2,
    width,
    height,
  };
}

/**
 * Canvas要素の内部解像度をデバイスピクセル比（Retina対応）に同期し、CSSピクセル座標系コンテキストを返す
 * @param {HTMLCanvasElement} canvas
 * @returns {{ctx: CanvasRenderingContext2D, width: number, height: number}}
 */
export function syncCanvasSize(canvas) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width, height };
}

/**
 * 4点を重心周りの角度順に並べ替え、蝶ネクタイ型の自己交差を防ぐ
 * @param {Array<{u: number, v: number}>} points
 * @returns {Array<{u: number, v: number}>}
 */
function sortPointsClockwise(points) {
  if (points.length !== 4) return points;
  const cx = points.reduce((acc, p) => acc + p.u, 0) / 4;
  const cy = points.reduce((acc, p) => acc + p.v, 0) / 4;
  return [...points].sort((a, b) => Math.atan2(a.v - cy, a.u - cx) - Math.atan2(b.v - cy, b.u - cx));
}

/**
 * 任意のステップ（Step 2 / Step 3 / Step 4）のオーバーレイCanvasに4点ROIを描画する共通関数
 * @param {HTMLCanvasElement} canvas
 * @param {HTMLVideoElement} video
 * @param {Array<{u: number, v: number}>} normalizedPoints
 * @param {Object} [options]
 * @param {boolean} [options.showHandles=false]
 * @param {number} [options.activeIndex=-1]
 */
export function drawRoiOverlay(canvas, video, normalizedPoints, options = {}) {
  if (!canvas || !video) return;
  const { showHandles = false, activeIndex = -1 } = options;

  const { ctx, width, height } = syncCanvasSize(canvas);
  ctx.clearRect(0, 0, width, height);

  if (!normalizedPoints || normalizedPoints.length === 0) return;

  const displayRect = getVideoDisplayRect(
    width,
    height,
    video.videoWidth || 16,
    video.videoHeight || 9
  );

  const pts = normalizedPoints.map((p) => ({
    x: displayRect.x + p.u * displayRect.width,
    y: displayRect.y + p.v * displayRect.height,
  }));

  // ポリゴン塗りつぶし（4点揃ったら閉じた面を強調）
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  if (pts.length === 4) {
    ctx.closePath();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.20)';
    ctx.fill();
  }

  // 枠線描画
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = pts.length === 4 ? '#2563eb' : '#38bdf8';
  ctx.setLineDash(pts.length === 4 ? [] : [6, 4]);
  ctx.stroke();
  ctx.restore();

  // 頂点ハンドル描画（1〜4番号付き）
  if (showHandles) {
    pts.forEach((pt, idx) => {
      const isActive = idx === activeIndex;
      const radius = isActive ? 15 : 13;

      ctx.save();
      // 外側の柔らかい影
      ctx.shadowColor = 'rgba(15, 23, 42, 0.35)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 2;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? '#1d4ed8' : '#2563eb';
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // 番号テキスト
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 12px Inter, "Noto Sans JP", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), pt.x, pt.y + 0.5);
      ctx.restore();
    });
  }
}

/**
 * Ray-casting（Even-Odd法）による多角形内外判定
 * @param {number} px
 * @param {number} py
 * @param {Array<{x: number, y: number}>} polygon
 * @returns {boolean}
 */
function isPointInPolygon(px, py, polygon) {
  let inside = false;
  const n = polygon.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Step 2 Canvas上での4点ROI選択UI（Pointer Events専用）
 */
export class RoiSelector {
  /**
   * @param {Object} options
   * @param {HTMLCanvasElement} [options.canvas]
   * @param {HTMLVideoElement} [options.video]
   * @param {(points: Array<{u: number, v: number}>) => void} [options.onChange]
   */
  constructor(options = {}) {
    this.canvas = options.canvas || document.getElementById('step2-roi-canvas');
    this.video = options.video || document.getElementById('step2-video');
    this.onChange = options.onChange || null;

    // 映像実領域に対する正規化座標 (u: 0..1, v: 0..1)
    this.points = [];
    this.draggingIndex = -1;
    this.activePointerId = null;
    this.hitRadiusPx = 24; // 指・Apple Pencilでも掴みやすい広めの判定半径

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onResize = this.render.bind(this);

    this._bindEvents();
  }

  _bindEvents() {
    if (!this.canvas) return;
    // CSSの touch-action: none をJS側でも保証
    this.canvas.style.touchAction = 'none';

    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);

    window.addEventListener('resize', this._onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.render());
      this._resizeObserver.observe(this.canvas);
    }
    if (this.video) {
      this.video.addEventListener('loadedmetadata', this._onResize);
    }
  }

  destroy() {
    if (this.canvas) {
      this.canvas.removeEventListener('pointerdown', this._onPointerDown);
      this.canvas.removeEventListener('pointermove', this._onPointerMove);
      this.canvas.removeEventListener('pointerup', this._onPointerUp);
      this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    }
    window.removeEventListener('resize', this._onResize);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    }
    if (this.video) {
      this.video.removeEventListener('loadedmetadata', this._onResize);
    }
  }

  /**
   * 選択中の4点をリセットする
   */
  reset() {
    this.points = [];
    this.draggingIndex = -1;
    this.activePointerId = null;
    this.render();
    this._notifyChange();
  }

  /**
   * 正規化座標配列を取得する（コピーを返す）
   * @returns {Array<{u: number, v: number}>}
   */
  getPoints() {
    return this.points.map((p) => ({ u: p.u, v: p.v }));
  }

  /**
   * 4点が指定完了しているか
   * @returns {boolean}
   */
  isComplete() {
    return this.points.length === 4;
  }

  render() {
    if (!this.canvas || !this.video) return;
    drawRoiOverlay(this.canvas, this.video, this.points, {
      showHandles: true,
      activeIndex: this.draggingIndex,
    });
  }

  // ------------------------------------------------------------------------
  // Pointer Events Handlers
  // ------------------------------------------------------------------------

  _onPointerDown(e) {
    if (!this._hasActiveVideo()) return;
    e.preventDefault();

    const pos = this._getCanvasPoint(e);
    const hitIdx = this._findHitPointIndex(pos.x, pos.y);

    if (hitIdx !== -1) {
      // 既存の頂点をドラッグ開始（微調整）
      this.draggingIndex = hitIdx;
      this.activePointerId = e.pointerId;
      this._capturePointer(e.pointerId);
      this.render();
      return;
    }

    if (this.points.length < 4) {
      const norm = this._canvasToNormalized(pos.x, pos.y);
      this.points.push(norm);

      // 4点目が置かれた時点で、Z字タップ等による交差を防ぐため時計回りに整列
      if (this.points.length === 4) {
        this.points = sortPointsClockwise(this.points);
        const inserted = this.points.findIndex(
          (p) => Math.abs(p.u - norm.u) < 1e-6 && Math.abs(p.v - norm.v) < 1e-6
        );
        this.draggingIndex = inserted;
      } else {
        this.draggingIndex = this.points.length - 1;
      }

      this.activePointerId = e.pointerId;
      this._capturePointer(e.pointerId);
      this.render();
      this._notifyChange();
    }
  }

  _onPointerMove(e) {
    if (this.draggingIndex === -1 || e.pointerId !== this.activePointerId) return;
    e.preventDefault();

    const pos = this._getCanvasPoint(e);
    this.points[this.draggingIndex] = this._canvasToNormalized(pos.x, pos.y);
    this.render();
  }

  _onPointerUp(e) {
    if (this.draggingIndex === -1 || e.pointerId !== this.activePointerId) return;
    e.preventDefault();

    if (this.points.length === 4) {
      this.points = sortPointsClockwise(this.points);
    }

    this.draggingIndex = -1;
    this.activePointerId = null;
    this._releasePointer(e.pointerId);
    this.render();
    this._notifyChange();
  }

  _hasActiveVideo() {
    if (!this.video) return false;
    return Boolean(this.video.src || this.video.srcObject) && (this.video.videoWidth > 0);
  }

  _getCanvasPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      rect,
    };
  }

  _getDisplayRect() {
    const rect = this.canvas.getBoundingClientRect();
    return getVideoDisplayRect(
      rect.width,
      rect.height,
      this.video?.videoWidth || 16,
      this.video?.videoHeight || 9
    );
  }

  _findHitPointIndex(cx, cy) {
    const dr = this._getDisplayRect();
    let bestIdx = -1;
    let bestDist = this.hitRadiusPx;

    this.points.forEach((p, idx) => {
      const px = dr.x + p.u * dr.width;
      const py = dr.y + p.v * dr.height;
      const dist = Math.hypot(cx - px, cy - py);
      if (dist <= bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });

    return bestIdx;
  }

  _canvasToNormalized(cx, cy) {
    const dr = this._getDisplayRect();
    const u = Math.min(1, Math.max(0, (cx - dr.x) / dr.width));
    const v = Math.min(1, Math.max(0, (cy - dr.y) / dr.height));
    return { u, v };
  }

  _capturePointer(pointerId) {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // ignore if unsupported
    }
  }

  _releasePointer(pointerId) {
    try {
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // ignore
    }
  }

  _notifyChange() {
    this._updateRoiUI();
    if (typeof this.onChange === 'function') {
      this.onChange(this.getPoints());
    }
  }

  _updateRoiUI() {
    const countEl = document.getElementById('roi-point-count');
    const badgeEl = document.getElementById('roi-point-badge');
    const resetBtn = document.getElementById('btn-roi-reset');
    const nextBtn = document.getElementById('btn-step2-next');

    const count = this.points.length;
    if (countEl) countEl.textContent = String(count);
    if (badgeEl) badgeEl.classList.toggle('is-complete', count === 4);
    if (resetBtn) resetBtn.disabled = count === 0;
    if (nextBtn) nextBtn.disabled = count !== 4;
  }
}

/**
 * RGB計測・動画スキャン・急変検出スナップショット撮影エンジン
 */
export class FogAnalyzer {
  /**
   * @param {Object} [options]
   * @param {HTMLCanvasElement} [options.workCanvas]
   * @param {number} [options.maxProcessEdge=400] 解析用縮小Canvasの長辺最大px
   */
  constructor(options = {}) {
    this.workCanvas =
      options.workCanvas ||
      document.getElementById('analyzer-work-canvas') ||
      document.createElement('canvas');
    this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true });

    // スナップショット生成用Canvas（ギャラリー・レポート用）
    this.snapCanvas = document.createElement('canvas');
    this.snapCtx = this.snapCanvas.getContext('2d');

    this.maxProcessEdge = options.maxProcessEdge || 400;
    this.maxSnapEdge = options.maxSnapEdge || 640;

    this.isRunning = false;
    this.isAborted = false;
    this.liveTimerId = null;

    this.samples = [];
    this.snapshots = [];
  }

  /**
   * 現在の映像フレームから、指定された4点ポリゴン内部のみのRGB平均値と平均輝度を計算する
   * @param {HTMLVideoElement} video
   * @param {Array<{u: number, v: number}>} normalizedRoi
   * @returns {{r: number, g: number, b: number, luminance: number, pixelCount: number}}
   */
  measureCurrentFrame(video, normalizedRoi) {
    if (!video || !normalizedRoi || normalizedRoi.length !== 4) {
      return { r: 0, g: 0, b: 0, luminance: 0, pixelCount: 0 };
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) {
      return { r: 0, g: 0, b: 0, luminance: 0, pixelCount: 0 };
    }

    // 長辺最大 maxProcessEdge (400px) へ縮小して高速処理
    const scale = Math.min(1, this.maxProcessEdge / Math.max(vw, vh));
    const w = Math.max(16, Math.round(vw * scale));
    const h = Math.max(16, Math.round(vh * scale));

    if (this.workCanvas.width !== w || this.workCanvas.height !== h) {
      this.workCanvas.width = w;
      this.workCanvas.height = h;
    }

    this.workCtx.drawImage(video, 0, 0, w, h);

    // ポリゴン頂点を縮小Canvasのピクセル座標に変換
    const polygon = normalizedRoi.map((pt) => ({
      x: pt.u * w,
      y: pt.v * h,
    }));

    // バウンディングボックス計算
    let minX = Math.floor(Math.min(...polygon.map((p) => p.x)));
    let maxX = Math.ceil(Math.max(...polygon.map((p) => p.x)));
    let minY = Math.floor(Math.min(...polygon.map((p) => p.y)));
    let maxY = Math.ceil(Math.max(...polygon.map((p) => p.y)));

    minX = Math.max(0, minX);
    minY = Math.max(0, minY);
    maxX = Math.min(w - 1, maxX);
    maxY = Math.min(h - 1, maxY);

    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;

    if (boxW <= 0 || boxH <= 0) {
      return { r: 0, g: 0, b: 0, luminance: 0, pixelCount: 0 };
    }

    const imageData = this.workCtx.getImageData(minX, minY, boxW, boxH);
    const data = imageData.data;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let row = 0; row < boxH; row++) {
      const py = minY + row + 0.5;
      const rowOffset = row * boxW * 4;
      for (let col = 0; col < boxW; col++) {
        const px = minX + col + 0.5;
        if (isPointInPolygon(px, py, polygon)) {
          const idx = rowOffset + col * 4;
          sumR += data[idx];
          sumG += data[idx + 1];
          sumB += data[idx + 2];
          count++;
        }
      }
    }

    if (count === 0) {
      return { r: 0, g: 0, b: 0, luminance: 0, pixelCount: 0 };
    }

    const r = Number((sumR / count).toFixed(1));
    const g = Number((sumG / count).toFixed(1));
    const b = Number((sumB / count).toFixed(1));
    const luminance = Number(((sumR + sumG + sumB) / (3 * count)).toFixed(1));

    return { r, g, b, luminance, pixelCount: count };
  }

  /**
   * 動画を指定間隔で自動シークスキャンし、全フレームRGBデータと定期・急変前後スナップショットを取得する
   * @param {Object} params
   * @param {HTMLVideoElement} params.video
   * @param {Array<{u: number, v: number}>} params.roi
   * @param {HTMLCanvasElement} [params.overlayCanvas]
   * @param {number} [params.sampleIntervalSec=0.5]
   * @param {number} [params.snapshotIntervalSec=5.0]
   * @param {number} [params.spikeThreshold=5.0]
   * @param {number} [params.fallbackDuration=0]
   * @param {(sample: Object, progressPct: number, duration: number) => void} [params.onProgress]
   * @returns {Promise<{samples: Array, snapshots: Array, aborted: boolean, duration: number}>}
   */
  async analyzeVideo({
    video,
    roi,
    overlayCanvas = document.getElementById('step3-overlay-canvas'),
    sampleIntervalSec = 0.5,
    snapshotIntervalSec = 5.0,
    spikeThreshold = 5.0,
    fallbackDuration = 0,
    onProgress,
  }) {
    if (!video) throw new Error('解析対象の動画要素が見つかりません。');
    if (!roi || roi.length !== 4) throw new Error('4つの計測点が指定されていません。');

    const duration =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : fallbackDuration;
    if (!duration || duration <= 0) {
      throw new Error('動画の長さ（再生時間）を取得できませんでした。');
    }

    this.stop();
    this.isRunning = true;
    this.isAborted = false;
    this.samples = [];
    this.snapshots = [];

    video.pause();
    video.muted = true;

    this._setAnalysisStatusUI('running', '計測中...');
    this._updateProgressUI(0, 0, duration);

    // 計測タイムスタンプ配列を生成（0秒から終端まで）
    const timestamps = [];
    for (let t = 0; t < duration; t += sampleIntervalSec) {
      timestamps.push(Number(t.toFixed(2)));
    }
    const lastTs = timestamps[timestamps.length - 1] ?? 0;
    if (duration - lastTs > 0.15) {
      timestamps.push(Number(Math.max(0, duration - 0.05).toFixed(2)));
    }

    let lastIntervalSnapTime = -Infinity;
    let prevSample = null;
    let prevFrameDataUrl = null;
    const capturedTimes = new Set();

    for (let i = 0; i < timestamps.length; i++) {
      if (this.isAborted) break;

      const t = timestamps[i];
      await this._seekToTime(video, t);
      if (this.isAborted) break;

      // オーバーレイにROI枠を描画
      if (overlayCanvas) {
        drawRoiOverlay(overlayCanvas, video, roi, { showHandles: false });
      }

      const rgb = this.measureCurrentFrame(video, roi);
      const sample = {
        timeSec: t,
        timeFormatted: formatTime(t, true),
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        luminance: rgb.luminance,
        pixelCount: rgb.pixelCount,
      };
      this.samples.push(sample);

      // UIリアルタイム数値・進捗を更新
      const progressPct = Math.round(((i + 1) / timestamps.length) * 100);
      this._updateMetricCardsUI(sample);
      this._updateProgressUI(progressPct, t, duration);

      // 急変判定（直前計測点からの平均輝度変化）
      const deltaLuma = prevSample ? sample.luminance - prevSample.luminance : 0;
      const isSpike = prevSample !== null && Math.abs(deltaLuma) >= spikeThreshold;
      const isIntervalDue =
        i === 0 || t - lastIntervalSnapTime >= snapshotIntervalSec - 0.001 || i === timestamps.length - 1;

      if (isSpike && prevSample && !capturedTimes.has(prevSample.timeSec) && prevFrameDataUrl) {
        // 急変「直前」フレームを保存
        capturedTimes.add(prevSample.timeSec);
        this.snapshots.push({
          id: `snap_${prevSample.timeSec}_before`,
          timeSec: prevSample.timeSec,
          timeFormatted: prevSample.timeFormatted,
          reason: 'spike_before',
          reasonLabel: '急変直前',
          r: prevSample.r,
          g: prevSample.g,
          b: prevSample.b,
          luminance: prevSample.luminance,
          deltaLuminance: 0,
          dataUrl: prevFrameDataUrl,
        });
      }

      if (isSpike || isIntervalDue) {
        const reason = isSpike ? 'spike' : 'interval';
        const reasonLabel = isSpike ? '急変時' : '定期';
        const snapUrl = this._captureSnapshotDataUrl(video, roi, sample, reasonLabel);

        if (!capturedTimes.has(t)) {
          capturedTimes.add(t);
          this.snapshots.push({
            id: `snap_${t}_${reason}`,
            timeSec: t,
            timeFormatted: sample.timeFormatted,
            reason,
            reasonLabel,
            r: sample.r,
            g: sample.g,
            b: sample.b,
            luminance: sample.luminance,
            deltaLuminance: Number(deltaLuma.toFixed(1)),
            dataUrl: snapUrl,
          });
        }
        if (isIntervalDue) {
          lastIntervalSnapTime = t;
        }
      }

      // 次フレームでの「急変直前」保存用に現在フレームを軽量キャッシュ
      prevSample = sample;
      prevFrameDataUrl = this._captureSnapshotDataUrl(video, roi, sample, '急変直前');

      if (typeof onProgress === 'function') {
        onProgress(sample, progressPct, duration);
      }

      // ブラウザ描画へ制御を戻す
      await new Promise((r) => window.requestAnimationFrame(r));
    }

    // スナップショットを時系列順に整列
    this.snapshots.sort((a, b) => a.timeSec - b.timeSec);

    const aborted = this.isAborted;
    this.isRunning = false;
    this._setAnalysisStatusUI(aborted ? 'idle' : 'done', aborted ? '中断しました' : '計測完了');

    return {
      samples: this.getSamples(),
      snapshots: this.getSnapshots(),
      aborted,
      duration,
    };
  }

  /**
   * ライブカメラ映像またはリアルタイム再生用の連続計測を開始する
   * @param {Object} params
   * @param {HTMLVideoElement} params.video
   * @param {Array<{u: number, v: number}>} params.roi
   * @param {HTMLCanvasElement} [params.overlayCanvas]
   * @param {number} [params.intervalMs=500]
   * @param {number} [params.snapshotIntervalSec=5.0]
   * @param {number} [params.spikeThreshold=5.0]
   * @param {(sample: Object) => void} [params.onSample]
   */
  startRealtimeAnalysis({
    video,
    roi,
    overlayCanvas = document.getElementById('step3-overlay-canvas'),
    intervalMs = 500,
    snapshotIntervalSec = 5.0,
    spikeThreshold = 5.0,
    onSample,
  }) {
    if (!video) throw new Error('映像要素が見つかりません。');
    if (!roi || roi.length !== 4) throw new Error('4つの計測点が指定されていません。');

    this.stop();
    this.isRunning = true;
    this.isAborted = false;
    this.samples = [];
    this.snapshots = [];

    const startTimeMs = performance.now();
    let lastIntervalSnapTime = -Infinity;
    let prevSample = null;
    let prevFrameDataUrl = null;
    const capturedTimes = new Set();

    this._setAnalysisStatusUI('running', 'リアルタイム計測中');

    const tick = () => {
      if (!this.isRunning || this.isAborted) return;

      const t = Number(((performance.now() - startTimeMs) / 1000).toFixed(2));
      if (overlayCanvas) {
        drawRoiOverlay(overlayCanvas, video, roi, { showHandles: false });
      }

      const rgb = this.measureCurrentFrame(video, roi);
      const sample = {
        timeSec: t,
        timeFormatted: formatTime(t, true),
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        luminance: rgb.luminance,
        pixelCount: rgb.pixelCount,
      };

      this.samples.push(sample);
      this._updateMetricCardsUI(sample);
      this._updateProgressUI(100, t, t);

      const deltaLuma = prevSample ? sample.luminance - prevSample.luminance : 0;
      const isSpike = prevSample !== null && Math.abs(deltaLuma) >= spikeThreshold;
      const isIntervalDue =
        this.samples.length === 1 || t - lastIntervalSnapTime >= snapshotIntervalSec - 0.05;

      if (isSpike && prevSample && !capturedTimes.has(prevSample.timeSec) && prevFrameDataUrl) {
        capturedTimes.add(prevSample.timeSec);
        this.snapshots.push({
          id: `snap_${prevSample.timeSec}_before`,
          timeSec: prevSample.timeSec,
          timeFormatted: prevSample.timeFormatted,
          reason: 'spike_before',
          reasonLabel: '急変直前',
          r: prevSample.r,
          g: prevSample.g,
          b: prevSample.b,
          luminance: prevSample.luminance,
          deltaLuminance: 0,
          dataUrl: prevFrameDataUrl,
        });
      }

      if (isSpike || isIntervalDue) {
        const reason = isSpike ? 'spike' : 'interval';
        const reasonLabel = isSpike ? '急変時' : '定期';
        const snapUrl = this._captureSnapshotDataUrl(video, roi, sample, reasonLabel);

        if (!capturedTimes.has(t)) {
          capturedTimes.add(t);
          this.snapshots.push({
            id: `snap_${t}_${reason}`,
            timeSec: t,
            timeFormatted: sample.timeFormatted,
            reason,
            reasonLabel,
            r: sample.r,
            g: sample.g,
            b: sample.b,
            luminance: sample.luminance,
            deltaLuminance: Number(deltaLuma.toFixed(1)),
            dataUrl: snapUrl,
          });
        }
        if (isIntervalDue) lastIntervalSnapTime = t;
      }

      prevSample = sample;
      prevFrameDataUrl = this._captureSnapshotDataUrl(video, roi, sample, '急変直前');

      if (typeof onSample === 'function') {
        onSample(sample);
      }
    };

    // 初回即時実行 + 定期インターバル
    tick();
    this.liveTimerId = window.setInterval(tick, intervalMs);
  }

  /**
   * 実行中のスキャンまたはリアルタイム計測を停止する
   */
  stop() {
    this.isAborted = true;
    this.isRunning = false;
    if (this.liveTimerId !== null) {
      window.clearInterval(this.liveTimerId);
      this.liveTimerId = null;
    }
    if (this.samples.length > 0) {
      this._setAnalysisStatusUI('done', '計測完了');
    } else {
      this._setAnalysisStatusUI('idle', '待機中');
    }
  }

  getSamples() {
    return [...this.samples];
  }

  getSnapshots() {
    return [...this.snapshots];
  }

  // ------------------------------------------------------------------------
  // Internal Helpers
  // ------------------------------------------------------------------------

  async _seekToTime(video, targetTime) {
    const safeTarget = Math.max(0, Math.min(targetTime, (video.duration || targetTime) - 0.01));

    // 現在時刻とほぼ同じなら seeked イベントは発火しないため即座に次フレームで解決
    if (Math.abs(video.currentTime - safeTarget) < 0.005) {
      await new Promise((r) => window.requestAnimationFrame(r));
      return;
    }

    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.removeEventListener('seeked', done);
        window.requestAnimationFrame(resolve);
      };

      const timer = window.setTimeout(done, 1500);
      video.addEventListener('seeked', done, { once: true });
      try {
        video.currentTime = safeTarget;
      } catch {
        done();
      }
    });
  }

  /**
   * 映像フレームに計測枠と時刻・RGB数値を焼き込んだJPEG DataURLを生成する
   */
  _captureSnapshotDataUrl(video, normalizedRoi, sample, tagLabel) {
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 360;
    const scale = Math.min(1, this.maxSnapEdge / Math.max(vw, vh));
    const w = Math.max(160, Math.round(vw * scale));
    const h = Math.max(90, Math.round(vh * scale));

    if (this.snapCanvas.width !== w || this.snapCanvas.height !== h) {
      this.snapCanvas.width = w;
      this.snapCanvas.height = h;
    }

    const ctx = this.snapCtx;
    ctx.drawImage(video, 0, 0, w, h);

    // ROI枠線を薄く描画
    if (normalizedRoi && normalizedRoi.length === 4) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(normalizedRoi[0].u * w, normalizedRoi[0].v * h);
      for (let i = 1; i < 4; i++) {
        ctx.lineTo(normalizedRoi[i].u * w, normalizedRoi[i].v * h);
      }
      ctx.closePath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.9)';
      ctx.stroke();
      ctx.restore();
    }

    // 隅に時刻と計測値スタンプを焼き込み
    const barHeight = 26;
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(0, h - barHeight, w, barHeight);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 12px Inter, "Noto Sans JP", sans-serif';
    ctx.textBaseline = 'middle';
    const stampText = `[${tagLabel}] ${sample.timeFormatted}  |  輝度:${sample.luminance.toFixed(1)}  (R:${sample.r.toFixed(1)} G:${sample.g.toFixed(1)} B:${sample.b.toFixed(1)})`;
    ctx.fillText(stampText, 10, h - barHeight / 2);
    ctx.restore();

    return this.snapCanvas.toDataURL('image/jpeg', 0.82);
  }

  _updateMetricCardsUI(sample) {
    const setVal = (id, barId, val) => {
      const el = document.getElementById(id);
      const bar = document.getElementById(barId);
      if (el) el.textContent = val.toFixed(1);
      if (bar) bar.style.width = `${Math.min(100, Math.max(0, (val / 255) * 100)).toFixed(1)}%`;
    };

    setVal('val-rgb-r', 'bar-rgb-r', sample.r);
    setVal('val-rgb-g', 'bar-rgb-g', sample.g);
    setVal('val-rgb-b', 'bar-rgb-b', sample.b);
    setVal('val-luminance', 'bar-luminance', sample.luminance);
  }

  _updateProgressUI(percent, currentSec, totalSec) {
    const textEl = document.getElementById('analysis-progress-text');
    const timeEl = document.getElementById('analysis-time-display');
    const barEl = document.getElementById('analysis-progress-bar');
    const fillEl = document.getElementById('analysis-progress-fill');

    const clamped = Math.min(100, Math.max(0, percent));
    if (textEl) textEl.textContent = `進行状況: ${clamped}%`;
    if (timeEl) {
      timeEl.textContent = `${formatTime(currentSec, true)} / ${formatTime(totalSec, true)}`;
    }
    if (barEl) barEl.setAttribute('aria-valuenow', String(clamped));
    if (fillEl) fillEl.style.width = `${clamped}%`;
  }

  _setAnalysisStatusUI(state, label) {
    const badge = document.getElementById('analysis-status-badge');
    const labelEl = document.getElementById('analysis-status-label');
    if (labelEl) labelEl.textContent = label;
    if (badge) {
      badge.classList.remove('status-idle', 'status-running', 'status-done');
      badge.classList.add(
        state === 'running' ? 'status-running' : state === 'done' ? 'status-done' : 'status-idle'
      );
    }
  }
}

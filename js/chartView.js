/**
 * js/chartView.js
 * - Chart.js による RGB（R, G, B, 平均輝度）時間変化グラフ描画
 * - カスタムプラグインによる赤い再生位置マーカー（縦線＋時刻ラベル）の滑らかな追従
 * - グラフ上クリック/タップによる動画シーク連動
 * - レポート出力用 PNG DataURL 書き出し & Step 4 KPI / ギャラリー描画
 */

import { formatTime } from './media.js';
import { drawRoiOverlay } from './analyzer.js';

/**
 * Safari互換の角丸矩形描画ヘルパー（ctx.roundRect未対応環境対策）
 */
function drawRoundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/**
 * Chart.js カスタムプラグイン：動画の現在再生時間位置に赤い縦線と時刻ラベルを描画する
 */
const playheadLinePlugin = {
  id: 'playheadLine',
  afterDatasetsDraw(chart, _args, pluginOptions) {
    if (!pluginOptions || pluginOptions.visible === false) return;

    const currentTime = pluginOptions.currentTime;
    if (!Number.isFinite(currentTime) || currentTime < 0) return;

    const { ctx, chartArea, scales } = chart;
    const xScale = scales?.x;
    if (!ctx || !chartArea || !xScale) return;

    const x = xScale.getPixelForValue(currentTime);
    if (!Number.isFinite(x)) return;

    // プロット領域外なら描画しない（少しの誤差は許容して端にスナップ）
    if (x < chartArea.left - 2 || x > chartArea.right + 2) return;
    const clampedX = Math.min(chartArea.right, Math.max(chartArea.left, x));

    ctx.save();

    // 縦線（赤い現在位置マーカー）
    ctx.beginPath();
    ctx.moveTo(clampedX, chartArea.top);
    ctx.lineTo(clampedX, chartArea.bottom);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#dc2626';
    ctx.stroke();

    // 上部の時刻ピルラベル
    const labelText = formatTime(currentTime, true);
    ctx.font = '700 11px Inter, "Noto Sans JP", sans-serif';
    const textMetrics = ctx.measureText(labelText);
    const padX = 7;
    const badgeW = textMetrics.width + padX * 2;
    const badgeH = 20;

    // 端で見切れないようX位置をクランプ
    let badgeX = clampedX - badgeW / 2;
    badgeX = Math.max(chartArea.left, Math.min(chartArea.right - badgeW, badgeX));
    const badgeY = chartArea.top + 4;

    drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 6);
    ctx.fillStyle = '#dc2626';
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labelText, badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);

    // 縦線上端に小さな丸ポインタ
    ctx.beginPath();
    ctx.arc(clampedX, chartArea.bottom, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();

    ctx.restore();
  },
};

export class ChartView {
  /**
   * @param {Object} [options]
   * @param {HTMLCanvasElement} [options.canvas]
   * @param {(timeSec: number) => void} [options.onSeek] グラフクリック/タップ時のシークコールバック
   */
  constructor(options = {}) {
    this.canvas = options.canvas || document.getElementById('rgb-chart-canvas');
    this.onSeek = options.onSeek || null;

    this.chart = null;
    this.samples = [];
    this.playheadTime = 0;

    // 動画再生同期用ハンドル
    this._boundVideo = null;
    this._rafId = null;
    this._videoListeners = null;
  }

  /**
   * 計測データ配列からRGB・平均輝度グラフを描画（または再描画）する
   * @param {Array<{timeSec: number, r: number, g: number, b: number, luminance: number}>} samples
   * @param {Object} [options]
   * @param {(timeSec: number) => void} [options.onSeek]
   */
  render(samples, options = {}) {
    if (typeof options.onSeek === 'function') {
      this.onSeek = options.onSeek;
    }

    if (!this.canvas) {
      throw new Error('グラフ描画用のCanvas要素（#rgb-chart-canvas）が見つかりません。');
    }
    if (typeof window.Chart === 'undefined') {
      throw new Error('Chart.js ライブラリが読み込まれていません。');
    }

    this.samples = Array.isArray(samples) ? [...samples].sort((a, b) => a.timeSec - b.timeSec) : [];
    this.playheadTime = this.samples.length > 0 ? this.samples[0].timeSec : 0;

    this.destroyChart();

    const maxTime =
      this.samples.length > 0 ? Math.max(1, this.samples[this.samples.length - 1].timeSec) : 10;

    const pointR = this.samples.map((s) => ({ x: s.timeSec, y: s.r }));
    const pointG = this.samples.map((s) => ({ x: s.timeSec, y: s.g }));
    const pointB = this.samples.map((s) => ({ x: s.timeSec, y: s.b }));
    const pointLuma = this.samples.map((s) => ({ x: s.timeSec, y: s.luminance }));

    const ctx = this.canvas.getContext('2d');

    this.chart = new window.Chart(ctx, {
      type: 'line',
      plugins: [playheadLinePlugin],
      data: {
        datasets: [
          {
            label: 'R（赤）',
            data: pointR,
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            borderWidth: 2.2,
            pointRadius: this.samples.length > 60 ? 0 : 2.5,
            pointHoverRadius: 5,
            tension: 0.15,
            fill: false,
          },
          {
            label: 'G（緑）',
            data: pointG,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.12)',
            borderWidth: 2.2,
            pointRadius: this.samples.length > 60 ? 0 : 2.5,
            pointHoverRadius: 5,
            tension: 0.15,
            fill: false,
          },
          {
            label: 'B（青）',
            data: pointB,
            borderColor: '#3b82f6',
            backgroundColor: 'rgba(59, 130, 246, 0.12)',
            borderWidth: 2.2,
            pointRadius: this.samples.length > 60 ? 0 : 2.5,
            pointHoverRadius: 5,
            tension: 0.15,
            fill: false,
          },
          {
            label: '平均輝度',
            data: pointLuma,
            borderColor: '#334155',
            backgroundColor: 'rgba(51, 65, 85, 0.10)',
            borderWidth: 2.5,
            borderDash: [6, 4],
            pointRadius: this.samples.length > 60 ? 0 : 2.5,
            pointHoverRadius: 5,
            tension: 0.15,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: {
          duration: 280,
        },
        interaction: {
          mode: 'nearest',
          axis: 'x',
          intersect: false,
        },
        onClick: (event) => {
          this._handleChartClick(event);
        },
        plugins: {
          playheadLine: {
            visible: true,
            currentTime: this.playheadTime,
          },
          legend: {
            display: true,
            position: 'top',
            align: 'start',
            labels: {
              usePointStyle: true,
              pointStyle: 'line',
              boxWidth: 22,
              padding: 14,
              color: '#334155',
              font: {
                family: 'Inter, "Noto Sans JP", sans-serif',
                size: 12,
                weight: '600',
              },
            },
          },
          tooltip: {
            backgroundColor: 'rgba(15, 23, 42, 0.92)',
            titleColor: '#f8fafc',
            bodyColor: '#e2e8f0',
            padding: 10,
            cornerRadius: 8,
            displayColors: true,
            callbacks: {
              title: (items) => {
                if (!items || items.length === 0) return '';
                const sec = items[0].parsed.x;
                return `経過時間: ${sec.toFixed(1)} 秒 (${formatTime(sec, true)})`;
              },
              label: (ctxItem) => {
                const val = ctxItem.parsed.y;
                return ` ${ctxItem.dataset.label}: ${val.toFixed(1)}`;
              },
            },
          },
        },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: Number(maxTime.toFixed(2)),
            title: {
              display: true,
              text: '経過時間（秒）',
              color: '#475569',
              font: {
                family: 'Inter, "Noto Sans JP", sans-serif',
                size: 12,
                weight: '600',
              },
            },
            grid: {
              color: 'rgba(226, 232, 240, 0.75)',
            },
            ticks: {
              color: '#64748b',
              font: { size: 11 },
              callback: (val) => `${Number(val).toFixed(val % 1 === 0 ? 0 : 1)}s`,
            },
          },
          y: {
            min: 0,
            max: 255,
            title: {
              display: true,
              text: 'RGB値 / 輝度（0〜255）',
              color: '#475569',
              font: {
                family: 'Inter, "Noto Sans JP", sans-serif',
                size: 12,
                weight: '600',
              },
            },
            grid: {
              color: 'rgba(226, 232, 240, 0.75)',
            },
            ticks: {
              stepSize: 50,
              color: '#64748b',
              font: { size: 11 },
            },
          },
        },
      },
    });

    this.renderKpis(this.samples);
    this._updateSyncedStrip(this.playheadTime);
  }

  /**
   * 動画の現在再生時間に合わせてグラフ上の赤い縦線マーカーを滑らかに更新する
   * @param {number} timeSec
   */
  updatePlayhead(timeSec) {
    if (!Number.isFinite(timeSec) || timeSec < 0) return;
    this.playheadTime = timeSec;

    if (this.chart) {
      const pluginOpts = this.chart.options?.plugins?.playheadLine;
      if (pluginOpts) {
        pluginOpts.currentTime = timeSec;
      }
      // アニメーション無しの軽量再描画で60fpsでも滑らかに追従
      this.chart.draw();
    }

    this._updateSyncedStrip(timeSec);
  }

  /**
   * グラフ全体を背景付きの綺麗なPNG画像（DataURL）として書き出す（レポート出力用）
   * @param {Object} [options]
   * @param {string} [options.backgroundColor='#ffffff']
   * @param {boolean} [options.hidePlayhead=true]
   * @returns {string} PNG DataURL
   */
  toPngDataUrl({ backgroundColor = '#ffffff', hidePlayhead = true } = {}) {
    if (!this.chart || !this.canvas) {
      return '';
    }

    const pluginOpts = this.chart.options?.plugins?.playheadLine;
    const prevVisible = pluginOpts ? pluginOpts.visible : true;

    if (hidePlayhead && pluginOpts) {
      pluginOpts.visible = false;
      this.chart.draw();
    }

    // 透明背景ではなく白背景を敷いた一時Canvasへ合成して書き出す
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = this.canvas.width;
    exportCanvas.height = this.canvas.height;
    const exportCtx = exportCanvas.getContext('2d');

    exportCtx.fillStyle = backgroundColor;
    exportCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    exportCtx.drawImage(this.canvas, 0, 0);

    const dataUrl = exportCanvas.toDataURL('image/png');

    // プレイヘッド表示状態を復元
    if (hidePlayhead && pluginOpts) {
      pluginOpts.visible = prevVisible;
      this.chart.draw();
    }

    return dataUrl;
  }

  /**
   * Step 4 の動画プレイヤー（#step4-video）とグラフの双方向リアルタイム同期を設定する
   * @param {Object} params
   * @param {HTMLVideoElement} [params.video]
   * @param {HTMLCanvasElement} [params.roiCanvas]
   * @param {Array<{u: number, v: number}>} [params.roi]
   */
  bindVideoSync({
    video = document.getElementById('step4-video'),
    roiCanvas = document.getElementById('step4-roi-canvas'),
    roi = [],
  } = {}) {
    this.unbindVideoSync();
    if (!video) return;

    this._boundVideo = video;

    const syncFrame = () => {
      this.updatePlayhead(video.currentTime || 0);
    };

    const drawRoi = () => {
      if (roiCanvas && roi && roi.length === 4) {
        drawRoiOverlay(roiCanvas, video, roi, { showHandles: false });
      }
    };

    const stopLoop = () => {
      if (this._rafId !== null) {
        window.cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    };

    const startLoop = () => {
      stopLoop();
      const loop = () => {
        if (!video.paused && !video.ended) {
          syncFrame();
          this._rafId = window.requestAnimationFrame(loop);
        } else {
          stopLoop();
        }
      };
      this._rafId = window.requestAnimationFrame(loop);
    };

    const onPlay = () => startLoop();
    const onPauseOrEnd = () => {
      stopLoop();
      syncFrame();
    };
    const onTimeUpdate = () => {
      if (video.paused) syncFrame();
    };
    const onSeeked = () => syncFrame();
    const onLoadedMeta = () => {
      drawRoi();
      syncFrame();
    };
    const onResize = () => drawRoi();

    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPauseOrEnd);
    video.addEventListener('ended', onPauseOrEnd);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('loadedmetadata', onLoadedMeta);
    window.addEventListener('resize', onResize);

    // 初期描画
    drawRoi();
    syncFrame();

    // グラフクリック時のシーク先をこの動画に接続（既存のonSeekがあれば併用）
    const userOnSeek = this.onSeek;
    this.onSeek = (targetTime) => {
      if (Number.isFinite(targetTime) && video) {
        const dur = Number.isFinite(video.duration) ? video.duration : targetTime;
        const clamped = Math.max(0, Math.min(dur, targetTime));
        try {
          video.currentTime = clamped;
        } catch {
          // ignore seek error before ready
        }
        this.updatePlayhead(clamped);
      }
      if (typeof userOnSeek === 'function') {
        userOnSeek(targetTime);
      }
    };

    this._videoListeners = {
      video,
      onPlay,
      onPauseOrEnd,
      onTimeUpdate,
      onSeeked,
      onLoadedMeta,
      onResize,
      stopLoop,
    };
  }

  /**
   * 動画との同期リスナーを安全に解除する
   */
  unbindVideoSync() {
    if (!this._videoListeners) return;
    const {
      video,
      onPlay,
      onPauseOrEnd,
      onTimeUpdate,
      onSeeked,
      onLoadedMeta,
      onResize,
      stopLoop,
    } = this._videoListeners;

    stopLoop();
    video.removeEventListener('play', onPlay);
    video.removeEventListener('pause', onPauseOrEnd);
    video.removeEventListener('ended', onPauseOrEnd);
    video.removeEventListener('timeupdate', onTimeUpdate);
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('loadedmetadata', onLoadedMeta);
    window.removeEventListener('resize', onResize);

    this._videoListeners = null;
    this._boundVideo = null;
  }

  /**
   * Step 4 のKPIカード（開始時・終了時・変化量）を更新する
   * @param {Array} samples
   */
  renderKpis(samples) {
    const initEl = document.getElementById('kpi-initial-luma');
    const finalEl = document.getElementById('kpi-final-luma');
    const changeEl = document.getElementById('kpi-luma-change');

    if (!samples || samples.length === 0) {
      if (initEl) initEl.textContent = '---';
      if (finalEl) finalEl.textContent = '---';
      if (changeEl) changeEl.textContent = '---';
      return;
    }

    const first = samples[0].luminance;
    const last = samples[samples.length - 1].luminance;
    const diff = last - first;
    const sign = diff > 0 ? '+' : '';

    if (initEl) initEl.textContent = first.toFixed(1);
    if (finalEl) finalEl.textContent = last.toFixed(1);
    if (changeEl) {
      changeEl.textContent = `${sign}${diff.toFixed(1)}`;
      changeEl.style.color =
        diff > 0.5 ? '#059669' : diff < -0.5 ? '#2563eb' : 'var(--text-primary)';
    }
  }

  /**
   * Step 4 の自動キャプチャ画像ギャラリーを描画する（クリックでその時刻へジャンプ）
   * @param {Array} snapshots
   * @param {(snap: Object) => void} [onSelectSnapshot]
   */
  renderCaptureGallery(snapshots, onSelectSnapshot) {
    const gridEl = document.getElementById('capture-gallery-grid');
    const emptyEl = document.getElementById('capture-gallery-empty');
    const countEl = document.getElementById('capture-count-badge');

    if (!gridEl) return;
    gridEl.innerHTML = '';

    const list = Array.isArray(snapshots) ? snapshots : [];
    if (countEl) countEl.textContent = `${list.length} 枚`;

    if (list.length === 0) {
      if (emptyEl) emptyEl.classList.remove('is-hidden');
      return;
    }

    if (emptyEl) emptyEl.classList.add('is-hidden');

    list.forEach((snap) => {
      const card = document.createElement('article');
      card.className = 'gallery-item';
      card.style.cursor = 'pointer';
      card.title = `${snap.timeFormatted} の映像へ移動`;

      const isSpike = snap.reason === 'spike' || snap.reason === 'spike_before';
      const tagClass = isSpike ? 'gallery-tag-spike' : 'gallery-tag-interval';

      card.innerHTML = `
        <img class="gallery-thumb" src="${snap.dataUrl}" alt="${snap.timeFormatted} キャプチャ画像" loading="lazy" />
        <div class="gallery-caption">
          <div class="gallery-caption-top">
            <span>${snap.timeFormatted}</span>
            <span class="gallery-tag ${tagClass}">${snap.reasonLabel || '記録'}</span>
          </div>
          <div class="gallery-rgb-text">
            輝度 ${snap.luminance.toFixed(1)} (R:${snap.r.toFixed(0)} G:${snap.g.toFixed(0)} B:${snap.b.toFixed(0)})
          </div>
        </div>
      `;

      card.addEventListener('click', () => {
        if (typeof this.onSeek === 'function') {
          this.onSeek(snap.timeSec);
        }
        if (typeof onSelectSnapshot === 'function') {
          onSelectSnapshot(snap);
        }
      });

      gridEl.appendChild(card);
    });
  }

  /**
   * Chartインスタンスを安全に破棄する
   */
  destroyChart() {
    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }
  }

  /**
   * グラフと動画同期のすべてのリソースを解放する
   */
  dispose() {
    this.unbindVideoSync();
    this.destroyChart();
    this.samples = [];
  }

  // ------------------------------------------------------------------------
  // Internal Helpers
  // ------------------------------------------------------------------------

  _handleChartClick(event) {
    if (!this.chart || !this.canvas) return;
    const nativeEvt = event?.native || event;
    if (!nativeEvt) return;

    const rect = this.canvas.getBoundingClientRect();
    let clientX;
    let clientY;

    if (nativeEvt.touches && nativeEvt.touches.length > 0) {
      clientX = nativeEvt.touches[0].clientX;
      clientY = nativeEvt.touches[0].clientY;
    } else {
      clientX = nativeEvt.clientX;
      clientY = nativeEvt.clientY;
    }

    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

    const xPx = clientX - rect.left;
    const yPx = clientY - rect.top;
    const { chartArea, scales } = this.chart;

    // 凡例や余白ではなく、グラフプロット領域内のクリック/タップのみシーク発動
    if (
      !chartArea ||
      !scales?.x ||
      xPx < chartArea.left ||
      xPx > chartArea.right ||
      yPx < chartArea.top ||
      yPx > chartArea.bottom
    ) {
      return;
    }

    const targetTime = scales.x.getValueForPixel(xPx);
    if (!Number.isFinite(targetTime)) return;

    const minT = scales.x.min ?? 0;
    const maxT = scales.x.max ?? targetTime;
    const clampedTime = Math.max(minT, Math.min(maxT, targetTime));

    this.updatePlayhead(clampedTime);
    if (typeof this.onSeek === 'function') {
      this.onSeek(clampedTime);
    }
  }

  _updateSyncedStrip(timeSec) {
    const timeBadge = document.getElementById('step4-playback-time');
    if (timeBadge) {
      timeBadge.textContent = formatTime(timeSec, true);
    }

    const rEl = document.getElementById('sync-val-r');
    const gEl = document.getElementById('sync-val-g');
    const bEl = document.getElementById('sync-val-b');
    const lEl = document.getElementById('sync-val-luma');
    if (!rEl && !gEl && !bEl && !lEl) return;

    const sample = this._getInterpolatedSample(timeSec);
    if (!sample) {
      if (rEl) rEl.textContent = '--';
      if (gEl) gEl.textContent = '--';
      if (bEl) bEl.textContent = '--';
      if (lEl) lEl.textContent = '--';
      return;
    }

    if (rEl) rEl.textContent = sample.r.toFixed(1);
    if (gEl) gEl.textContent = sample.g.toFixed(1);
    if (bEl) bEl.textContent = sample.b.toFixed(1);
    if (lEl) lEl.textContent = sample.luminance.toFixed(1);
  }

  /**
   * 指定時刻に最も近い（または前後サンプル間を線形補間した）RGB値を返す
   */
  _getInterpolatedSample(timeSec) {
    const list = this.samples;
    if (!list || list.length === 0) return null;
    if (list.length === 1 || timeSec <= list[0].timeSec) return list[0];
    if (timeSec >= list[list.length - 1].timeSec) return list[list.length - 1];

    // 二分探索で前後のサンプルを特定
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].timeSec === timeSec) return list[mid];
      if (list[mid].timeSec < timeSec) lo = mid + 1;
      else hi = mid - 1;
    }

    const prev = list[Math.max(0, hi)];
    const next = list[Math.min(list.length - 1, lo)];
    const span = next.timeSec - prev.timeSec;
    if (span <= 0) return prev;

    const ratio = (timeSec - prev.timeSec) / span;
    return {
      timeSec,
      r: prev.r + (next.r - prev.r) * ratio,
      g: prev.g + (next.g - prev.g) * ratio,
      b: prev.b + (next.b - prev.b) * ratio,
      luminance: prev.luminance + (next.luminance - prev.luminance) * ratio,
    };
  }
}

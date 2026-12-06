/**
 * js/main.js
 * アプリケーション統合エントリーポイント
 * - Step 1〜4 ウィザード制御・バリデーション・ガイダンス更新
 * - media.js / analyzer.js / chartView.js / exporter.js の連携
 * - トースト通知・保存履歴モーダル制御
 */

import { MediaManager, formatTime } from './media.js';
import { RoiSelector, FogAnalyzer, drawRoiOverlay } from './analyzer.js';
import { ChartView } from './chartView.js';
import {
  exportCsv,
  exportHtmlReport,
  formatDisplayDateTime,
} from './exporter.js';

const HISTORY_STORAGE_KEY = 'fogsense_local_history_v1';

const appState = {
  currentStep: 1,
  maxUnlockedStep: 1,
  title: '',
  memo: '',
  mode: 'video', // 'video' | 'camera'
  createdAt: null,
  roi: [],
  samples: [],
  snapshots: [],
  duration: 0,
};

let mediaManager;
let roiSelector;
let analyzer;
let chartView;

// ============================================================================
// UI Helpers (Icons, Toasts, Guidance, Modals)
// ============================================================================

function refreshLucideIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

/**
 * 親切なトースト通知を表示する
 * @param {string} message
 * @param {'info'|'success'|'warning'|'error'} [type='info']
 */
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const iconName =
    type === 'success'
      ? 'check-circle-2'
      : type === 'warning'
      ? 'alert-triangle'
      : type === 'error'
      ? 'alert-circle'
      : 'info';

  const bgColor =
    type === 'success'
      ? '#065f46'
      : type === 'warning'
      ? '#92400e'
      : type === 'error'
      ? '#991b1b'
      : '#0f172a';

  const item = document.createElement('div');
  item.className = 'toast-item';
  item.style.backgroundColor = bgColor;
  item.innerHTML = `<i data-lucide="${iconName}" style="width:18px;height:18px;flex-shrink:0;"></i><span></span>`;
  item.querySelector('span').textContent = message;

  container.appendChild(item);
  refreshLucideIcons();

  window.setTimeout(() => {
    item.style.opacity = '0';
    item.style.transition = 'opacity 200ms ease';
    window.setTimeout(() => item.remove(), 220);
  }, 3600);
}

function setBannerText(stepNum, htmlText) {
  const el = document.getElementById(`step-${stepNum}-heading`);
  if (el) el.innerHTML = htmlText;
}

// ============================================================================
// Step Wizard Navigation
// ============================================================================

function updateStep2DynamicGuidance() {
  const mediaInfo = mediaManager.getMediaInfo();
  const hasMedia = mediaInfo.hasPlayableVideo || mediaInfo.isLiveCamera;
  const roiDone = roiSelector.isComplete();

  if (!hasMedia) {
    if (appState.mode === 'camera') {
      setBannerText(
        2,
        '<strong>「カメラを起動」</strong>を押し、録画（またはプレビュー）した映像上の<strong>「4つの角」</strong>をタップしてください。'
      );
    } else {
      setBannerText(
        2,
        '動画ファイルを選び、霧を計測したい場所の<strong>「4つの角」</strong>を順番にタップして囲んでください。'
      );
    }
  } else if (!roiDone) {
    setBannerText(
      2,
      `映像上で霧の濃度を測りたい範囲の<strong>「4つの角」</strong>をタップしてください（現在 ${roiSelector.getPoints().length}/4 点）。`
    );
  } else {
    setBannerText(
      2,
      '4点の指定が完了しました！必要なら頂点をドラッグして微調整し、<strong>「範囲を確定して解析へ」</strong>を押してください。'
    );
  }
}

function updateStep2NextButtonState() {
  const nextBtn = document.getElementById('btn-step2-next');
  if (!nextBtn) return;
  const mediaInfo = mediaManager.getMediaInfo();
  const hasMedia = mediaInfo.hasPlayableVideo || mediaInfo.isLiveCamera;
  const ready = hasMedia && roiSelector.isComplete() && !mediaManager.isRecording;
  nextBtn.disabled = !ready;
}

function goToStep(stepNum) {
  appState.currentStep = stepNum;
  if (stepNum > appState.maxUnlockedStep) {
    appState.maxUnlockedStep = stepNum;
  }

  for (let i = 1; i <= 4; i++) {
    const section = document.getElementById(`step-${i}`);
    const tab = document.getElementById(`step-tab-${i}`);

    if (section) {
      section.classList.toggle('is-active', i === stepNum);
    }
    if (tab) {
      tab.classList.toggle('is-active', i === stepNum);
      tab.classList.toggle('is-completed', i < stepNum || (i < appState.maxUnlockedStep && i !== stepNum));
      tab.disabled = i > appState.maxUnlockedStep;
      if (i === stepNum) {
        tab.setAttribute('aria-current', 'step');
      } else {
        tab.removeAttribute('aria-current');
      }
    }
  }

  if (stepNum === 2) {
    updateStep2DynamicGuidance();
    updateStep2NextButtonState();
    window.requestAnimationFrame(() => roiSelector.render());
  } else if (stepNum === 3) {
    const step3Video = document.getElementById('step3-video');
    const step3Overlay = document.getElementById('step3-overlay-canvas');
    window.requestAnimationFrame(() => {
      if (step3Video && step3Overlay && appState.roi.length === 4) {
        drawRoiOverlay(step3Overlay, step3Video, appState.roi, { showHandles: false });
      }
    });
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ============================================================================
// Step 1 Setup
// ============================================================================

function syncModeUI(mode) {
  appState.mode = mode;
  const cardVideo = document.getElementById('mode-card-video');
  const cardCamera = document.getElementById('mode-card-camera');
  const warningAlert = document.getElementById('camera-warning-alert');
  const videoPanel = document.getElementById('video-source-panel');
  const cameraPanel = document.getElementById('camera-source-panel');

  if (cardVideo) cardVideo.classList.toggle('is-selected', mode === 'video');
  if (cardCamera) cardCamera.classList.toggle('is-selected', mode === 'camera');
  if (warningAlert) warningAlert.classList.toggle('is-hidden', mode !== 'camera');

  if (videoPanel) videoPanel.classList.toggle('is-hidden', mode !== 'video');
  if (cameraPanel) cameraPanel.classList.toggle('is-hidden', mode !== 'camera');
}

function initStep1() {
  const titleInput = document.getElementById('experiment-title');
  const memoInput = document.getElementById('experiment-memo');
  const titleErr = document.getElementById('title-validation-msg');
  const radioVideo = document.getElementById('mode-radio-video');
  const radioCamera = document.getElementById('mode-radio-camera');
  const btnNext = document.getElementById('btn-step1-next');

  titleInput?.addEventListener('input', () => {
    if (titleInput.value.trim()) {
      titleInput.classList.remove('is-invalid');
      titleErr?.classList.add('is-hidden');
    }
  });

  const handleModeChange = (newMode) => {
    if (appState.mode !== newMode) {
      // モード切替時はカメラリソースを安全に停止
      mediaManager.stopCameraStream();
      resetCameraButtonsUI();
    }
    syncModeUI(newMode);
  };

  radioVideo?.addEventListener('change', () => {
    if (radioVideo.checked) handleModeChange('video');
  });
  radioCamera?.addEventListener('change', () => {
    if (radioCamera.checked) handleModeChange('camera');
  });

  btnNext?.addEventListener('click', () => {
    const rawTitle = titleInput ? titleInput.value.trim() : '';
    if (!rawTitle) {
      titleInput?.classList.add('is-invalid');
      titleErr?.classList.remove('is-hidden');
      titleInput?.focus();
      showToast('実験タイトルを入力してから次へ進んでください。', 'warning');
      return;
    }

    appState.title = rawTitle;
    appState.memo = memoInput ? memoInput.value.trim() : '';
    syncModeUI(radioCamera?.checked ? 'camera' : 'video');

    appState.maxUnlockedStep = Math.max(appState.maxUnlockedStep, 2);
    goToStep(2);
  });
}

// ============================================================================
// Step 2 Setup (Media Input + Camera + 4-Point ROI)
// ============================================================================

function resetCameraButtonsUI() {
  const btnInit = document.getElementById('btn-camera-init');
  const btnFlip = document.getElementById('btn-camera-flip');
  const btnStart = document.getElementById('btn-record-start');
  const btnStop = document.getElementById('btn-record-stop');

  if (btnInit) btnInit.disabled = false;
  if (btnFlip) btnFlip.disabled = true;
  if (btnStart) {
    btnStart.disabled = true;
    btnStart.classList.remove('is-hidden');
  }
  if (btnStop) btnStop.classList.add('is-hidden');
}

function initStep2() {
  const btnCamInit = document.getElementById('btn-camera-init');
  const btnCamFlip = document.getElementById('btn-camera-flip');
  const btnRecStart = document.getElementById('btn-record-start');
  const btnRecStop = document.getElementById('btn-record-stop');
  const btnRoiReset = document.getElementById('btn-roi-reset');
  const btnBack = document.getElementById('btn-step2-back');
  const btnNext = document.getElementById('btn-step2-next');

  // 動画ファイルアップロード・D&D結線
  mediaManager.bindVideoUploadUI({
    onVideoLoaded: (meta) => {
      appState.duration = meta.duration;
      appState.samples = [];
      appState.snapshots = [];
      roiSelector.reset();
      updateStep2DynamicGuidance();
      updateStep2NextButtonState();
      showToast(`動画を読み込みました（${formatTime(meta.duration, true)}）。4つの角をタップしてください。`, 'success');
    },
    onError: (err) => {
      showToast(err.message || '動画の読み込みに失敗しました。', 'error');
    },
  });

  // カメラ起動
  btnCamInit?.addEventListener('click', async () => {
    try {
      btnCamInit.disabled = true;
      await mediaManager.startCamera();
      if (btnCamFlip) btnCamFlip.disabled = false;
      if (btnRecStart) btnRecStart.disabled = false;
      updateStep2DynamicGuidance();
      updateStep2NextButtonState();
      roiSelector.render();
      showToast('カメラを起動しました。録画または4点範囲指定を行えます。', 'success');
    } catch (err) {
      btnCamInit.disabled = false;
      showToast(err.message || 'カメラの起動に失敗しました。', 'error');
    }
  });

  // 前後カメラ切替
  btnCamFlip?.addEventListener('click', async () => {
    try {
      await mediaManager.flipCamera();
      roiSelector.render();
      showToast('カメラを切り替えました。', 'info');
    } catch (err) {
      showToast(err.message || 'カメラを切り替えられませんでした。', 'error');
    }
  });

  // 録画開始
  btnRecStart?.addEventListener('click', () => {
    try {
      mediaManager.startRecording({
        onError: (err) => showToast(err.message, 'error'),
      });
      btnRecStart.classList.add('is-hidden');
      btnRecStop?.classList.remove('is-hidden');
      if (btnCamInit) btnCamInit.disabled = true;
      if (btnCamFlip) btnCamFlip.disabled = true;
      updateStep2NextButtonState();
      showToast('録画を開始しました。霧が変化したら「録画停止」を押してください。', 'info');
    } catch (err) {
      showToast(err.message || '録画を開始できませんでした。', 'error');
    }
  });

  // 録画停止 → Blob再生セット
  btnRecStop?.addEventListener('click', async () => {
    try {
      btnRecStop.disabled = true;
      const recorded = await mediaManager.stopRecording();
      appState.duration = recorded.duration;
      appState.samples = [];
      appState.snapshots = [];

      btnRecStop.classList.add('is-hidden');
      btnRecStop.disabled = false;
      btnRecStart?.classList.remove('is-hidden');
      if (btnRecStart) btnRecStart.disabled = true;
      if (btnCamInit) btnCamInit.disabled = false;
      if (btnCamFlip) btnCamFlip.disabled = true;

      roiSelector.render();
      updateStep2DynamicGuidance();
      updateStep2NextButtonState();
      showToast(
        `録画を保存しました（${formatTime(recorded.duration, true)}）。4点を指定して次へ進んでください。`,
        'success'
      );
    } catch (err) {
      btnRecStop.disabled = false;
      showToast(err.message || '録画の停止処理に失敗しました。', 'error');
    }
  });

  // 4点リセット
  btnRoiReset?.addEventListener('click', () => {
    roiSelector.reset();
    showToast('4点の指定をリセットしました。もう一度4つの角をタップしてください。', 'info');
  });

  btnBack?.addEventListener('click', () => {
    if (mediaManager.isRecording) {
      showToast('録画中は戻れません。先に「録画停止」を押してください。', 'warning');
      return;
    }
    goToStep(1);
  });

  // Step 2 → Step 3 バリデーション付き遷移
  btnNext?.addEventListener('click', async () => {
    if (mediaManager.isRecording) {
      showToast('録画を停止してから解析画面へ進んでください。', 'warning');
      return;
    }

    const mediaInfo = mediaManager.getMediaInfo();
    if (!mediaInfo.hasPlayableVideo && !mediaInfo.isLiveCamera) {
      showToast(
        appState.mode === 'camera'
          ? '先にカメラを起動（または録画）してください。'
          : '先に動画ファイルを選択してください。',
        'warning'
      );
      return;
    }

    if (!roiSelector.isComplete()) {
      const remaining = 4 - roiSelector.getPoints().length;
      showToast(`計測範囲が未完成です。映像上であと ${remaining} 点タップしてください。`, 'warning');
      return;
    }

    appState.roi = roiSelector.getPoints();

    try {
      const step3Video = document.getElementById('step3-video');
      await mediaManager.attachCurrentMediaToVideo(step3Video);
      resetStep3UI();
      appState.maxUnlockedStep = Math.max(appState.maxUnlockedStep, 3);
      goToStep(3);
    } catch (err) {
      showToast(err.message || '解析画面の映像準備に失敗しました。', 'error');
    }
  });
}

// ============================================================================
// Step 3 Setup (Automatic Scan / Realtime Analysis)
// ============================================================================

function resetStep3UI() {
  ['val-rgb-r', 'val-rgb-g', 'val-rgb-b', 'val-luminance'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = '---';
  });
  ['bar-rgb-r', 'bar-rgb-g', 'bar-rgb-b', 'bar-luminance'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.width = '0%';
  });

  const fill = document.getElementById('analysis-progress-fill');
  const txt = document.getElementById('analysis-progress-text');
  const timeEl = document.getElementById('analysis-time-display');
  const statusBadge = document.getElementById('analysis-status-badge');
  const statusLabel = document.getElementById('analysis-status-label');

  if (fill) fill.style.width = '0%';
  if (txt) txt.textContent = '進行状況: 0%';
  if (timeEl) timeEl.textContent = `00:00.0 / ${formatTime(appState.duration, true)}`;
  if (statusBadge) {
    statusBadge.classList.remove('status-running', 'status-done');
    statusBadge.classList.add('status-idle');
  }
  if (statusLabel) statusLabel.textContent = '待機中';

  const btnStart = document.getElementById('btn-analysis-start');
  const btnStop = document.getElementById('btn-analysis-stop');
  const btnNext = document.getElementById('btn-step3-next');
  const btnBack = document.getElementById('btn-step3-back');

  btnStart?.classList.remove('is-hidden');
  if (btnStart) btnStart.disabled = false;
  btnStop?.classList.add('is-hidden');
  if (btnNext) btnNext.disabled = appState.samples.length === 0;
  if (btnBack) btnBack.disabled = false;

  setBannerText(
    3,
    '<strong>「自動計測をスタート」</strong>を押すと、指定した四角形の中のRGB変化を自動で読み取り・記録します。'
  );
}

function initStep3() {
  const btnStart = document.getElementById('btn-analysis-start');
  const btnStop = document.getElementById('btn-analysis-stop');
  const btnBack = document.getElementById('btn-step3-back');
  const btnNext = document.getElementById('btn-step3-next');
  const step3Video = document.getElementById('step3-video');
  const step3Overlay = document.getElementById('step3-overlay-canvas');

  btnStart?.addEventListener('click', async () => {
    const mediaInfo = mediaManager.getMediaInfo();
    if (!appState.roi || appState.roi.length !== 4) {
      showToast('4つの計測点が設定されていません。Step 2に戻ってください。', 'warning');
      return;
    }

    btnStart.classList.add('is-hidden');
    btnStop?.classList.remove('is-hidden');
    if (btnBack) btnBack.disabled = true;
    if (btnNext) btnNext.disabled = true;

    setBannerText(
      3,
      '<strong>計測を実行中...</strong> そのまましばらくお待ちください（途中で停止することもできます）。'
    );

    if (mediaInfo.hasPlayableVideo) {
      try {
        const result = await analyzer.analyzeVideo({
          video: step3Video,
          roi: appState.roi,
          overlayCanvas: step3Overlay,
          sampleIntervalSec: 0.5,
          snapshotIntervalSec: 5.0,
          spikeThreshold: 5.0,
          fallbackDuration: mediaInfo.duration || appState.duration,
        });

        appState.samples = result.samples;
        appState.snapshots = result.snapshots;
        appState.duration = result.duration;
        appState.createdAt = new Date();

        btnStop?.classList.add('is-hidden');
        btnStart.classList.remove('is-hidden');
        if (btnBack) btnBack.disabled = false;

        if (appState.samples.length > 0) {
          if (btnNext) btnNext.disabled = false;
          appState.maxUnlockedStep = Math.max(appState.maxUnlockedStep, 4);
          setBannerText(
            3,
            result.aborted
              ? '計測を停止しました。ここまでの記録で<strong>「グラフとレポートを確認」</strong>へ進めます。'
              : '計測が完了しました！<strong>「グラフとレポートを確認」</strong>を押して結果を見てみましょう。'
          );
          showToast(
            result.aborted
              ? `計測を停止しました（${appState.samples.length} 点記録）。`
              : `計測が完了しました！（${appState.samples.length} 点 / キャプチャ ${appState.snapshots.length} 枚）`,
            'success'
          );
        } else {
          showToast('計測データが得られませんでした。もう一度お試しください。', 'warning');
        }
      } catch (err) {
        btnStop?.classList.add('is-hidden');
        btnStart.classList.remove('is-hidden');
        if (btnBack) btnBack.disabled = false;
        showToast(err.message || '解析中にエラーが発生しました。', 'error');
      }
    } else if (mediaInfo.isLiveCamera) {
      // カメラ録画せずライブストリームのまま計測するモード
      try {
        analyzer.startRealtimeAnalysis({
          video: step3Video,
          roi: appState.roi,
          overlayCanvas: step3Overlay,
          intervalMs: 500,
          snapshotIntervalSec: 5.0,
          spikeThreshold: 5.0,
        });
        showToast('ライブ計測を開始しました。終了する時は「計測を停止する」を押してください。', 'info');
      } catch (err) {
        btnStop?.classList.add('is-hidden');
        btnStart.classList.remove('is-hidden');
        if (btnBack) btnBack.disabled = false;
        showToast(err.message || 'ライブ計測を開始できませんでした。', 'error');
      }
    } else {
      btnStop?.classList.add('is-hidden');
      btnStart.classList.remove('is-hidden');
      if (btnBack) btnBack.disabled = false;
      showToast('解析対象の映像がありません。Step 2へ戻って映像を読み込んでください。', 'warning');
    }
  });

  btnStop?.addEventListener('click', () => {
    analyzer.stop();
    btnStop.classList.add('is-hidden');
    btnStart?.classList.remove('is-hidden');
    if (btnBack) btnBack.disabled = false;

    const samples = analyzer.getSamples();
    if (samples.length > 0) {
      appState.samples = samples;
      appState.snapshots = analyzer.getSnapshots();
      appState.duration = samples[samples.length - 1].timeSec;
      appState.createdAt = new Date();
      if (btnNext) btnNext.disabled = false;
      appState.maxUnlockedStep = Math.max(appState.maxUnlockedStep, 4);
      setBannerText(
        3,
        '計測を停止しました。<strong>「グラフとレポートを確認」</strong>からデータを確認できます。'
      );
      showToast(`計測を停止しました（${samples.length} 点記録済み）。`, 'info');
    }
  });

  btnBack?.addEventListener('click', async () => {
    if (analyzer.isRunning) {
      showToast('計測を停止してから前の画面に戻ってください。', 'warning');
      return;
    }
    const step2Video = document.getElementById('step2-video');
    await mediaManager.attachCurrentMediaToVideo(step2Video).catch(() => {});
    goToStep(2);
  });

  btnNext?.addEventListener('click', async () => {
    if (appState.samples.length === 0) {
      showToast('先に「自動計測をスタート」を押してデータを取得してください。', 'warning');
      return;
    }
    await prepareStep4Dashboard();
    appState.maxUnlockedStep = Math.max(appState.maxUnlockedStep, 4);
    goToStep(4);
  });
}

// ============================================================================
// Step 4 Setup (Dashboard, Video-Chart Sync, Export & Local History)
// ============================================================================

async function prepareStep4Dashboard() {
  const titleEl = document.getElementById('result-title-display');
  const dateEl = document.getElementById('result-date-display');
  const modeBadge = document.getElementById('result-mode-badge');
  const sampleCountEl = document.getElementById('result-sample-count');

  const created = appState.createdAt || new Date();
  if (titleEl) titleEl.textContent = appState.title || '無題の実験';
  if (dateEl) {
    const span = dateEl.querySelector('span');
    if (span) span.textContent = formatDisplayDateTime(created);
  }
  if (modeBadge) {
    modeBadge.textContent = appState.mode === 'camera' ? 'カメラ撮影' : '動画解析';
  }
  if (sampleCountEl) {
    const span = sampleCountEl.querySelector('span');
    if (span) span.textContent = `${appState.samples.length} サンプル`;
  }

  // グラフ描画
  chartView.render(appState.samples);

  // キャプチャギャラリー描画
  chartView.renderCaptureGallery(appState.snapshots, (snap) => {
    showToast(`${snap.timeFormatted}（${snap.reasonLabel}）の位置へ移動しました。`, 'info');
  });

  // 動画プレイヤーとグラフのリアルタイム連動設定
  const step4Video = document.getElementById('step4-video');
  const step4RoiCanvas = document.getElementById('step4-roi-canvas');
  const mediaInfo = mediaManager.getMediaInfo();

  if (mediaInfo.hasPlayableVideo && step4Video) {
    try {
      await mediaManager.attachCurrentMediaToVideo(step4Video);
      chartView.bindVideoSync({
        video: step4Video,
        roiCanvas: step4RoiCanvas,
        roi: appState.roi,
      });
    } catch (err) {
      showToast('再生用動画の準備中にエラーが発生しました。', 'warning');
    }
  } else {
    // ライブカメラのみで録画なしの場合もギャラリー/グラフクリックは動くよう同期解除のみ行う
    chartView.unbindVideoSync();
  }
}

function initStep4() {
  const btnCsv = document.getElementById('btn-export-csv');
  const btnHtml = document.getElementById('btn-export-html');
  const btnCloud = document.getElementById('btn-save-cloud');
  const btnBack = document.getElementById('btn-step4-back');
  const btnNew = document.getElementById('btn-new-experiment');

  btnCsv?.addEventListener('click', () => {
    try {
      const filename = exportCsv({
        title: appState.title,
        createdAt: appState.createdAt || new Date(),
        samples: appState.samples,
      });
      showToast(`CSVをダウンロードしました（${filename}）`, 'success');
    } catch (err) {
      showToast(err.message || 'CSV出力に失敗しました。', 'error');
    }
  });

  btnHtml?.addEventListener('click', () => {
    try {
      const chartPngDataUrl = chartView.toPngDataUrl({
        backgroundColor: '#ffffff',
        hidePlayhead: true,
      });
      const filename = exportHtmlReport({
        title: appState.title,
        memo: appState.memo,
        mode: appState.mode,
        createdAt: appState.createdAt || new Date(),
        samples: appState.samples,
        snapshots: appState.snapshots,
        chartPngDataUrl,
      });
      showToast(`iPad閲覧用レポートをダウンロードしました（${filename}）`, 'success');
    } catch (err) {
      showToast(err.message || 'HTMLレポートの出力に失敗しました。', 'error');
    }
  });

  btnCloud?.addEventListener('click', () => {
    if (appState.samples.length === 0) {
      showToast('保存する計測データがありません。', 'warning');
      return;
    }
    const saved = saveExperimentToLocalHistory();
    if (saved) {
      showToast(
        'この端末の「過去の保存データ」に記録しました。（クラウド共有は今後拡張予定です）',
        'success'
      );
    } else {
      showToast('端末の保存容量が不足しているため記録できませんでした。', 'warning');
    }
  });

  btnBack?.addEventListener('click', async () => {
    chartView.unbindVideoSync();
    const step3Video = document.getElementById('step3-video');
    await mediaManager.attachCurrentMediaToVideo(step3Video).catch(() => {});
    goToStep(3);
  });

  btnNew?.addEventListener('click', () => {
    resetEntireExperiment();
    showToast('新しい実験の準備が整いました。', 'info');
  });
}

function resetEntireExperiment() {
  analyzer.stop();
  chartView.dispose();
  mediaManager.dispose();
  roiSelector.reset();

  appState.title = '';
  appState.memo = '';
  appState.mode = 'video';
  appState.createdAt = null;
  appState.roi = [];
  appState.samples = [];
  appState.snapshots = [];
  appState.duration = 0;
  appState.maxUnlockedStep = 1;

  const titleInput = document.getElementById('experiment-title');
  const memoInput = document.getElementById('experiment-memo');
  const radioVideo = document.getElementById('mode-radio-video');
  const fileInput = document.getElementById('video-file-input');
  const dropzone = document.getElementById('video-dropzone');
  const infoBar = document.getElementById('selected-video-info');
  const emptyState = document.getElementById('step2-empty-state');

  if (titleInput) {
    titleInput.value = '';
    titleInput.classList.remove('is-invalid');
  }
  if (memoInput) memoInput.value = '';
  if (radioVideo) radioVideo.checked = true;
  if (fileInput) fileInput.value = '';
  dropzone?.classList.remove('is-hidden');
  infoBar?.classList.add('is-hidden');
  emptyState?.classList.remove('is-hidden');

  resetCameraButtonsUI();
  syncModeUI('video');
  goToStep(1);
}

// ============================================================================
// Stepper Tabs & Modals (History / Auth Placeholder)
// ============================================================================

function initStepperTabs() {
  for (let i = 1; i <= 4; i++) {
    const tab = document.getElementById(`step-tab-${i}`);
    tab?.addEventListener('click', async () => {
      if (i > appState.maxUnlockedStep) return;
      if (analyzer.isRunning || mediaManager.isRecording) {
        showToast('計測中または録画中はステップを移動できません。', 'warning');
        return;
      }
      if (i === 4) {
        await prepareStep4Dashboard();
      } else {
        chartView.unbindVideoSync();
      }
      goToStep(i);
    });
  }
}

function loadLocalHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveExperimentToLocalHistory() {
  const list = loadLocalHistory();
  const entry = {
    id: `exp_${Date.now()}`,
    title: appState.title || '無題の実験',
    memo: appState.memo || '',
    mode: appState.mode,
    createdAtIso: (appState.createdAt || new Date()).toISOString(),
    samples: appState.samples,
    // 容量圧迫を防ぐため、履歴保存時は代表スナップショットを最大6枚に制限
    snapshots: appState.snapshots.slice(0, 6),
  };

  list.unshift(entry);
  const trimmed = list.slice(0, 15);
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
    return true;
  } catch {
    // 画像込みで容量オーバーした場合は数値データのみで再保存
    try {
      entry.snapshots = [];
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
      return true;
    } catch {
      return false;
    }
  }
}

function renderHistoryModalList() {
  const container = document.getElementById('history-list-container');
  if (!container) return;

  const list = loadLocalHistory();
  if (list.length === 0) {
    container.innerHTML = '<p class="modal-empty-text">保存された実験データはまだありません。</p>';
    return;
  }

  container.innerHTML = '';
  list.forEach((item) => {
    const row = document.createElement('div');
    row.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px;border:1px solid var(--border-color);border-radius:10px;margin-bottom:10px;flex-wrap:wrap;';

    const dateStr = formatDisplayDateTime(new Date(item.createdAtIso));
    const count = Array.isArray(item.samples) ? item.samples.length : 0;

    row.innerHTML = `
      <div>
        <div style="font-weight:700;font-size:0.95rem;"></div>
        <div style="font-size:0.8rem;color:var(--text-muted);">${dateStr} ・ ${count} サンプル</div>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn btn-secondary btn-sm btn-hist-csv">CSV</button>
        <button type="button" class="btn btn-primary btn-sm btn-hist-open">グラフ表示</button>
      </div>
    `;
    row.querySelector('div > div').textContent = item.title;

    row.querySelector('.btn-hist-csv').addEventListener('click', () => {
      try {
        const fn = exportCsv({
          title: item.title,
          createdAt: new Date(item.createdAtIso),
          samples: item.samples,
        });
        showToast(`CSVをダウンロードしました（${fn}）`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    row.querySelector('.btn-hist-open').addEventListener('click', async () => {
      appState.title = item.title;
      appState.memo = item.memo || '';
      appState.mode = item.mode || 'video';
      appState.createdAt = new Date(item.createdAtIso);
      appState.samples = item.samples || [];
      appState.snapshots = item.snapshots || [];
      appState.roi = [];
      appState.maxUnlockedStep = 4;

      mediaManager.dispose();
      document.getElementById('history-modal')?.classList.add('is-hidden');
      await prepareStep4Dashboard();
      goToStep(4);
      showToast(`「${item.title}」の保存データを読み込みました。`, 'info');
    });

    container.appendChild(row);
  });
}

function initModals() {
  const histModal = document.getElementById('history-modal');
  const authModal = document.getElementById('auth-modal');

  document.getElementById('btn-open-history')?.addEventListener('click', () => {
    renderHistoryModalList();
    histModal?.classList.remove('is-hidden');
  });
  document.getElementById('btn-close-history')?.addEventListener('click', () => {
    histModal?.classList.add('is-hidden');
  });

  document.getElementById('btn-login-trigger')?.addEventListener('click', () => {
    authModal?.classList.remove('is-hidden');
  });
  document.getElementById('btn-close-auth')?.addEventListener('click', () => {
    authModal?.classList.add('is-hidden');
  });

  [histModal, authModal].forEach((modal) => {
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('is-hidden');
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      histModal?.classList.add('is-hidden');
      authModal?.classList.add('is-hidden');
    }
  });
}

// ============================================================================
// Bootstrap Application
// ============================================================================

function initApp() {
  mediaManager = new MediaManager();
  roiSelector = new RoiSelector({
    onChange: (points) => {
      appState.roi = points;
      updateStep2DynamicGuidance();
      updateStep2NextButtonState();
    },
  });
  analyzer = new FogAnalyzer();
  chartView = new ChartView();

  initStep1();
  initStep2();
  initStep3();
  initStep4();
  initStepperTabs();
  initModals();

  syncModeUI('video');
  goToStep(1);
  refreshLucideIcons();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}

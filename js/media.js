/**
 * js/media.js
 * 動画ファイルの読み込み・メタデータ取得・リアルタイムカメラ撮影（iPad Safari互換MediaRecorder）
 */

/**
 * 秒数を mm:ss または mm:ss.t 形式にフォーマットする
 * @param {number} seconds
 * @param {boolean} showTenths
 * @returns {string}
 */
export function formatTime(seconds, showTenths = false) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return showTenths ? '00:00.0' : '00:00';
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (!showTenths) return `${mm}:${ss}`;
  const tenths = Math.floor((seconds % 1) * 10);
  return `${mm}:${ss}.${tenths}`;
}

/**
 * ファイルサイズを人間が読みやすい形式にフォーマットする
 * @param {number} bytes
 * @returns {string}
 */
export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, exp);
  return `${val.toFixed(exp === 0 ? 0 : 1)} ${units[exp]}`;
}

/**
 * ブラウザ（iPad Safari / Chrome / Edge 等）で対応する録画用MIMEタイプを自動判定する
 * @returns {string} サポートされているMIMEタイプ（未指定フォールバック時は空文字）
 */
export function detectSupportedRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }

  // iPad SafariはMP4優先、PC Chrome/EdgeはWebM優先で対応形式を探索
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];

  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // ignore unsupported check error
    }
  }
  return '';
}

export class MediaManager {
  /**
   * @param {Object} options
   * @param {HTMLVideoElement} [options.step2Video]
   */
  constructor(options = {}) {
    this.step2Video = options.step2Video || document.getElementById('step2-video');

    // アクティブなメディアソース状態
    this.sourceType = null; // 'file' | 'recorded' | 'live'
    this.mediaUrl = null;
    this.mediaBlob = null;
    this.fileName = '';
    this.mimeType = '';
    this.duration = 0;
    this.videoWidth = 0;
    this.videoHeight = 0;

    // カメラ・録画関連
    this.stream = null;
    this.facingMode = 'environment'; // 背面カメラ優先
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.isRecording = false;
    this.recordStartTime = 0;
    this.recordTimerId = null;
  }

  /**
   * 動画ファイル（MP4 / MOV / WebM 等）を検証して読み込み、メタデータを取得する
   * @param {File} file
   * @param {HTMLVideoElement} [targetVideo]
   * @returns {Promise<{url: string, file: File, name: string, size: number, duration: number, width: number, height: number}>}
   */
  async loadVideoFile(file, targetVideo = this.step2Video) {
    if (!file) {
      throw new Error('動画ファイルが選択されていません。');
    }

    const isVideoMime = file.type && file.type.startsWith('video/');
    const isVideoExt = /\.(mp4|mov|m4v|webm|avi|mkv)$/i.test(file.name || '');
    if (!isVideoMime && !isVideoExt) {
      throw new Error('動画ファイル（MP4 / MOV / WebM 等）を選択してください。');
    }

    // 既存カメラやURLを安全に解放
    this.stopCameraStream();
    this._revokeMediaUrl();

    const objectUrl = URL.createObjectURL(file);
    this.mediaUrl = objectUrl;
    this.mediaBlob = file;
    this.sourceType = 'file';
    this.fileName = file.name;
    this.mimeType = file.type || 'video/mp4';

    const meta = await this._attachUrlAndReadMetadata(targetVideo, objectUrl);
    this.duration = meta.duration;
    this.videoWidth = meta.width;
    this.videoHeight = meta.height;

    this._updateFileInfoUI(file, meta);

    return {
      url: objectUrl,
      file,
      name: file.name,
      size: file.size,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
    };
  }

  /**
   * index.html の Step 2 動画選択UI（ドロップゾーン & input）へイベントを結線するヘルパー
   * @param {Object} callbacks
   * @param {(meta: Object) => void} [callbacks.onVideoLoaded]
   * @param {(error: Error) => void} [callbacks.onError]
   */
  bindVideoUploadUI({ onVideoLoaded, onError } = {}) {
    const dropzone = document.getElementById('video-dropzone');
    const fileInput = document.getElementById('video-file-input');
    const btnSelect = document.getElementById('btn-select-video');
    const btnChange = document.getElementById('btn-change-video');

    if (!dropzone || !fileInput) return;

    const handleFile = async (file) => {
      if (!file) return;
      try {
        const meta = await this.loadVideoFile(file, this.step2Video);
        if (typeof onVideoLoaded === 'function') onVideoLoaded(meta);
      } catch (err) {
        if (typeof onError === 'function') onError(err);
      }
    };

    if (btnSelect) {
      btnSelect.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.click();
      });
    }

    if (btnChange) {
      btnChange.addEventListener('click', () => {
        fileInput.value = '';
        fileInput.click();
      });
    }

    dropzone.addEventListener('click', () => {
      fileInput.click();
    });

    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });

    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      handleFile(file);
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });

    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('is-dragover');
    });

    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      handleFile(file);
    });
  }

  /**
   * 背面カメラ（environment）を優先してカメラストリームを起動し、<video>にプレビュー表示する
   * @param {HTMLVideoElement} [targetVideo]
   * @param {'environment'|'user'} [preferredFacing]
   * @returns {Promise<{stream: MediaStream, width: number, height: number, facingMode: string}>}
   */
  async startCamera(targetVideo = this.step2Video, preferredFacing = this.facingMode) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('このブラウザはカメラ撮影に対応していません。HTTPS環境で開いているか確認してください。');
    }

    this.stopCameraStream();
    this.facingMode = preferredFacing;

    const primaryConstraints = {
      video: {
        facingMode: { ideal: this.facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    };

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
    } catch (err) {
      // 制約が厳しすぎる環境（一部PCカメラ等）では最小制約でフォールバック
      if (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError') {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } else {
        throw new Error(this._translateCameraError(err));
      }
    }

    this.stream = stream;
    this.sourceType = 'live';

    if (targetVideo) {
      targetVideo.srcObject = stream;
      targetVideo.removeAttribute('src');
      targetVideo.muted = true;
      targetVideo.playsInline = true;
      targetVideo.setAttribute('playsinline', '');
      targetVideo.setAttribute('webkit-playsinline', '');

      await new Promise((resolve) => {
        const onLoaded = () => {
          targetVideo.removeEventListener('loadedmetadata', onLoaded);
          resolve();
        };
        if (targetVideo.readyState >= 1) {
          resolve();
        } else {
          targetVideo.addEventListener('loadedmetadata', onLoaded, { once: true });
        }
      });

      await targetVideo.play();
      this.videoWidth = targetVideo.videoWidth || 1280;
      this.videoHeight = targetVideo.videoHeight || 720;
    }

    const emptyState = document.getElementById('step2-empty-state');
    if (emptyState) emptyState.classList.add('is-hidden');

    return {
      stream: this.stream,
      width: this.videoWidth,
      height: this.videoHeight,
      facingMode: this.facingMode,
    };
  }

  /**
   * 前面カメラと背面カメラを切り替える
   * @param {HTMLVideoElement} [targetVideo]
   */
  async flipCamera(targetVideo = this.step2Video) {
    if (this.isRecording) {
      throw new Error('録画中はカメラを切り替えられません。先に録画を停止してください。');
    }
    const nextFacing = this.facingMode === 'environment' ? 'user' : 'environment';
    return this.startCamera(targetVideo, nextFacing);
  }

  /**
   * MediaRecorderによる録画を開始する（iPad Safari互換MIME自動判定付き）
   * @param {Object} [options]
   * @param {(elapsedSec: number) => void} [options.onTimerTick]
   * @param {(error: Error) => void} [options.onError]
   */
  startRecording({ onTimerTick, onError } = {}) {
    if (!this.stream) {
      throw new Error('カメラが起動していません。先にカメラを起動してください。');
    }
    if (this.isRecording) {
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('このブラウザでは動画録画（MediaRecorder）が利用できません。');
    }

    const mimeType = detectSupportedRecorderMimeType();
    this.mimeType = mimeType;
    this.recordedChunks = [];

    try {
      this.mediaRecorder = mimeType
        ? new MediaRecorder(this.stream, { mimeType })
        : new MediaRecorder(this.stream);
    } catch (err) {
      // 指定MIMEで失敗した場合はオプションなしで再試行
      this.mediaRecorder = new MediaRecorder(this.stream);
      this.mimeType = this.mediaRecorder.mimeType || '';
    }

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    this.mediaRecorder.onerror = (event) => {
      const error = event.error || new Error('録画中にエラーが発生しました。');
      if (typeof onError === 'function') onError(error);
    };

    // Safari互換のため500msスライスでチャンクを取得
    this.mediaRecorder.start(500);
    this.isRecording = true;
    this.recordStartTime = performance.now();

    this._updateRecordingStatusUI(true, 0);
    this._clearRecordTimer();
    this.recordTimerId = window.setInterval(() => {
      const elapsedSec = (performance.now() - this.recordStartTime) / 1000;
      this._updateRecordingStatusUI(true, elapsedSec);
      if (typeof onTimerTick === 'function') {
        onTimerTick(elapsedSec);
      }
    }, 200);
  }

  /**
   * 録画を停止し、Blobから再生可能な動画URLを生成して<video>にセットする
   * @param {HTMLVideoElement} [targetVideo]
   * @returns {Promise<{blob: Blob, url: string, mimeType: string, duration: number, width: number, height: number}>}
   */
  async stopRecording(targetVideo = this.step2Video) {
    if (!this.mediaRecorder || !this.isRecording) {
      throw new Error('現在録画中ではありません。');
    }

    const elapsedSec = Math.max(0.1, (performance.now() - this.recordStartTime) / 1000);
    this._clearRecordTimer();
    this.isRecording = false;
    this._updateRecordingStatusUI(false, elapsedSec);

    const recorder = this.mediaRecorder;

    const blob = await new Promise((resolve, reject) => {
      const handleStop = () => {
        const finalType =
          this.mimeType ||
          recorder.mimeType ||
          (this.recordedChunks[0] && this.recordedChunks[0].type) ||
          'video/mp4';
        const resultBlob = new Blob(this.recordedChunks, { type: finalType });
        resolve(resultBlob);
      };

      recorder.addEventListener('stop', handleStop, { once: true });
      recorder.addEventListener(
        'error',
        (e) => reject(e.error || new Error('録画停止時にエラーが発生しました。')),
        { once: true }
      );

      if (recorder.state !== 'inactive') {
        recorder.stop();
      } else {
        handleStop();
      }
    });

    this.mediaRecorder = null;
    this.recordedChunks = [];

    // 録画完了後はカメラストリームを解放し、録画データ（Blob URL）を再生対象に切替
    this.stopCameraStream();
    this._revokeMediaUrl();

    const objectUrl = URL.createObjectURL(blob);
    this.mediaUrl = objectUrl;
    this.mediaBlob = blob;
    this.sourceType = 'recorded';
    this.mimeType = blob.type || 'video/mp4';
    this.fileName = `camera_capture_${Date.now()}.${this.mimeType.includes('webm') ? 'webm' : 'mp4'}`;

    const meta = await this._attachUrlAndReadMetadata(targetVideo, objectUrl, elapsedSec);
    this.duration = meta.duration;
    this.videoWidth = meta.width;
    this.videoHeight = meta.height;

    return {
      blob,
      url: objectUrl,
      mimeType: this.mimeType,
      duration: this.duration,
      width: this.videoWidth,
      height: this.videoHeight,
    };
  }

  /**
   * 他のステップの <video>（Step 3 / Step 4）へ現在の解析対象動画をアタッチする
   * @param {HTMLVideoElement} videoElement
   * @returns {Promise<{duration: number, width: number, height: number}>}
   */
  async attachCurrentMediaToVideo(videoElement) {
    if (!videoElement) return { duration: 0, width: 0, height: 0 };

    if (this.mediaUrl) {
      return this._attachUrlAndReadMetadata(videoElement, this.mediaUrl, this.duration);
    }

    if (this.stream) {
      videoElement.srcObject = this.stream;
      videoElement.muted = true;
      videoElement.playsInline = true;
      await videoElement.play().catch(() => {});
      return {
        duration: 0,
        width: videoElement.videoWidth || this.videoWidth,
        height: videoElement.videoHeight || this.videoHeight,
      };
    }

    throw new Error('読み込まれた映像または起動中のカメラがありません。');
  }

  /**
   * カメラストリームのみを安全に停止・解放する
   */
  stopCameraStream() {
    this._clearRecordTimer();
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // ignore stop errors on cleanup
      }
    }
    this.isRecording = false;
    this.mediaRecorder = null;

    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      this.stream = null;
    }

    if (this.step2Video && this.step2Video.srcObject) {
      this.step2Video.srcObject = null;
    }
  }

  /**
   * 全リソース（カメラ・録画・Blob URL）を完全に解放する
   */
  dispose() {
    this.stopCameraStream();
    this._revokeMediaUrl();
    this.mediaBlob = null;
    this.sourceType = null;
    this.duration = 0;
    this.videoWidth = 0;
    this.videoHeight = 0;

    if (this.step2Video) {
      this.step2Video.removeAttribute('src');
      this.step2Video.load();
    }
  }

  /**
   * 現在のメディア状態を返す
   */
  getMediaInfo() {
    return {
      sourceType: this.sourceType,
      url: this.mediaUrl,
      blob: this.mediaBlob,
      fileName: this.fileName,
      mimeType: this.mimeType,
      duration: this.duration,
      width: this.videoWidth,
      height: this.videoHeight,
      isLiveCamera: this.sourceType === 'live' && Boolean(this.stream),
      hasPlayableVideo: Boolean(this.mediaUrl),
    };
  }

  // ------------------------------------------------------------------------
  // Internal Helpers
  // ------------------------------------------------------------------------

  async _attachUrlAndReadMetadata(videoEl, url, fallbackDuration = 0) {
    if (!videoEl) {
      return { duration: fallbackDuration, width: 0, height: 0 };
    }

    videoEl.pause();
    videoEl.srcObject = null;
    videoEl.preload = 'auto';
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.src = url;
    videoEl.load();

    await new Promise((resolve, reject) => {
      const onMeta = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('動画の読み込みに失敗しました。対応していない動画形式の可能性があります。'));
      };
      const cleanup = () => {
        videoEl.removeEventListener('loadedmetadata', onMeta);
        videoEl.removeEventListener('error', onError);
      };

      if (videoEl.readyState >= 1) {
        resolve();
      } else {
        videoEl.addEventListener('loadedmetadata', onMeta, { once: true });
        videoEl.addEventListener('error', onError, { once: true });
      }
    });

    // ChromeのWebM録画でdurationがInfinityになる問題を解消するワークアラウンド
    let duration = videoEl.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      duration = await this._resolveInfinityDuration(videoEl, fallbackDuration);
    }

    // iPad Safariでは再生前にフレームが黒画になることがあるため先頭付近へシークして初回フレームを描画
    if (duration > 0.05) {
      await new Promise((resolve) => {
        const timer = window.setTimeout(resolve, 600);
        const onSeeked = () => {
          window.clearTimeout(timer);
          resolve();
        };
        videoEl.addEventListener('seeked', onSeeked, { once: true });
        try {
          videoEl.currentTime = 0.02;
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });
    }

    const emptyState = document.getElementById('step2-empty-state');
    if (emptyState && videoEl === this.step2Video) {
      emptyState.classList.add('is-hidden');
    }

    return {
      duration: Number.isFinite(duration) && duration > 0 ? duration : fallbackDuration,
      width: videoEl.videoWidth || 0,
      height: videoEl.videoHeight || 0,
    };
  }

  async _resolveInfinityDuration(videoEl, fallbackDuration) {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(fallbackDuration), 800);
      const onTimeUpdate = () => {
        videoEl.removeEventListener('timeupdate', onTimeUpdate);
        window.clearTimeout(timer);
        const resolved = Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : fallbackDuration;
        try {
          videoEl.currentTime = 0;
        } catch {
          // ignore
        }
        resolve(resolved);
      };

      videoEl.addEventListener('timeupdate', onTimeUpdate, { once: true });
      try {
        videoEl.currentTime = 1e6;
      } catch {
        window.clearTimeout(timer);
        resolve(fallbackDuration);
      }
    });
  }

  _updateFileInfoUI(file, meta) {
    const dropzone = document.getElementById('video-dropzone');
    const infoBar = document.getElementById('selected-video-info');
    const nameEl = document.getElementById('selected-video-name');
    const metaEl = document.getElementById('selected-video-meta');

    if (dropzone) dropzone.classList.add('is-hidden');
    if (infoBar) infoBar.classList.remove('is-hidden');
    if (nameEl) nameEl.textContent = file.name;
    if (metaEl) {
      const durText = formatTime(meta.duration, true);
      const resText = meta.width && meta.height ? `${meta.width}×${meta.height}` : '解像度不明';
      const sizeText = formatFileSize(file.size);
      metaEl.textContent = `長さ ${durText} ・ ${resText} ・ ${sizeText}`;
    }
  }

  _updateRecordingStatusUI(isRecording, elapsedSec) {
    const badge = document.getElementById('recording-status-badge');
    const timerEl = document.getElementById('recording-timer');

    if (timerEl) {
      timerEl.textContent = formatTime(elapsedSec, false);
    }
    if (badge) {
      badge.classList.toggle('status-recording', isRecording);
      badge.classList.toggle('status-idle', !isRecording);
    }
  }

  _clearRecordTimer() {
    if (this.recordTimerId !== null) {
      window.clearInterval(this.recordTimerId);
      this.recordTimerId = null;
    }
  }

  _revokeMediaUrl() {
    if (this.mediaUrl) {
      try {
        URL.revokeObjectURL(this.mediaUrl);
      } catch {
        // ignore
      }
      this.mediaUrl = null;
    }
  }

  _translateCameraError(err) {
    if (!err) return 'カメラの起動に失敗しました。';
    switch (err.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'カメラの使用が許可されていません。ブラウザやiPadの設定でカメラアクセスを許可してください。';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return '利用可能なカメラが見つかりませんでした。';
      case 'NotReadableError':
      case 'TrackStartError':
        return '他のアプリがカメラを使用中のため起動できません。';
      default:
        return `カメラ起動エラー: ${err.message || err.name}`;
    }
  }
}

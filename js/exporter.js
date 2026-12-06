/**
 * js/exporter.js
 * - 安全なファイル名生成（日時＋実験タイトル）
 * - Excel文字化け防止 UTF-8 BOM付き CSVダウンロード
 * - iPad Safari / 印刷(PDF化)対応 単体HTMLレポート生成・ダウンロード
 */

import { formatTime } from './media.js';

/**
 * HTMLエスケープ（レポート生成時のXSS・崩れ防止）
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 日時を YYYYMMDD_HHMM 形式で返す
 * @param {Date} date
 * @returns {string}
 */
function formatDateStamp(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}_${hh}${min}`;
}

/**
 * 日時を人間向け表記（YYYY/MM/DD HH:MM）で返す
 * @param {Date} date
 * @returns {string}
 */
export function formatDisplayDateTime(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}/${mm}/${dd} ${hh}:${min}`;
}

/**
 * OSの禁止文字を除去・置換し、安全なファイル名を生成する
 * 例: 20261206_1430_送風実験1.csv
 * @param {string} title
 * @param {Date} [date]
 * @param {string} [extension] 例: 'csv', 'html'
 * @returns {string}
 */
export function buildSafeFilename(title, date = new Date(), extension = '') {
  const stamp = formatDateStamp(date);
  const rawTitle = String(title || '').trim() || '無題の実験';

  // Windows / macOS / iPadOS のファイル名禁止文字・制御文字をアンダースコアへ置換
  let safeTitle = rawTitle
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!safeTitle) safeTitle = '無題の実験';
  if (safeTitle.length > 60) safeTitle = safeTitle.slice(0, 60);

  const base = `${stamp}_${safeTitle}`;
  return extension ? `${base}.${extension.replace(/^\./, '')}` : base;
}

/**
 * 計測データ配列から統計サマリー（初期・最小・最大・終了・変化量・50%変化時間の目安）を計算する
 * @param {Array<{timeSec: number, r: number, g: number, b: number, luminance: number}>} samples
 */
export function computeExperimentStats(samples = []) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return {
      count: 0,
      durationSec: 0,
      initialLuma: 0,
      finalLuma: 0,
      minLuma: 0,
      maxLuma: 0,
      deltaLuma: 0,
      halfChangeTimeSec: null,
      halfChangeText: 'データなし',
    };
  }

  const sorted = [...samples].sort((a, b) => a.timeSec - b.timeSec);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  let minLuma = Infinity;
  let maxLuma = -Infinity;
  for (const s of sorted) {
    if (s.luminance < minLuma) minLuma = s.luminance;
    if (s.luminance > maxLuma) maxLuma = s.luminance;
  }

  const deltaLuma = last.luminance - first.luminance;

  // 初期値→終了値の中間（50%到達点）を線形補間で推定
  let halfChangeTimeSec = null;
  let halfChangeText = '変化が小さいため算出対象外';

  if (Math.abs(deltaLuma) >= 2.0 && sorted.length >= 2) {
    const target = first.luminance + deltaLuma * 0.5;
    const increasing = deltaLuma > 0;

    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const crossed = increasing
        ? prev.luminance <= target && curr.luminance >= target
        : prev.luminance >= target && curr.luminance <= target;

      if (crossed) {
        const spanLuma = curr.luminance - prev.luminance;
        const ratio = Math.abs(spanLuma) > 1e-6 ? (target - prev.luminance) / spanLuma : 0;
        const estTime = prev.timeSec + (curr.timeSec - prev.timeSec) * Math.max(0, Math.min(1, ratio));
        halfChangeTimeSec = Number(estTime.toFixed(1));
        halfChangeText = `約 ${halfChangeTimeSec.toFixed(1)} 秒`;
        break;
      }
    }
  }

  return {
    count: sorted.length,
    durationSec: last.timeSec,
    initialLuma: first.luminance,
    finalLuma: last.luminance,
    minLuma,
    maxLuma,
    deltaLuma,
    halfChangeTimeSec,
    halfChangeText,
  };
}

/**
 * ファイルをブラウザ上でダウンロードさせる（iPad Safari互換）
 */
function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  // iPad Safari等でダウンロード開始前にURLが破棄されないよう余裕を持って解放
  window.setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * UTF-8 BOM付きCSV文字列を生成する
 * 列：経過時間(秒), R平均, G平均, B平均, 平均輝度
 * @param {Array} samples
 * @returns {string}
 */
export function buildCsvContent(samples = []) {
  const BOM = '\uFEFF';
  const header = '経過時間(秒),R平均,G平均,B平均,平均輝度';
  const rows = [...samples]
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((s) =>
      [
        Number(s.timeSec).toFixed(2),
        Number(s.r).toFixed(1),
        Number(s.g).toFixed(1),
        Number(s.b).toFixed(1),
        Number(s.luminance).toFixed(1),
      ].join(',')
    );

  return BOM + [header, ...rows].join('\r\n');
}

/**
 * CSVファイルをダウンロードする
 * @param {Object} experimentData
 * @param {string} experimentData.title
 * @param {Date} [experimentData.createdAt]
 * @param {Array} experimentData.samples
 * @returns {string} 保存されたファイル名
 */
export function exportCsv({ title, createdAt = new Date(), samples = [] }) {
  if (!samples || samples.length === 0) {
    throw new Error('出力する計測データがありません。');
  }
  const csvText = buildCsvContent(samples);
  const filename = buildSafeFilename(title, createdAt, 'csv');
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * 外部ファイル非依存の単体HTMLレポート文字列を生成する（iPad閲覧・印刷/PDF化最適化）
 * @param {Object} experimentData
 * @returns {string}
 */
export function buildHtmlReportString({
  title = '無題の実験',
  memo = '',
  mode = 'video',
  createdAt = new Date(),
  samples = [],
  snapshots = [],
  chartPngDataUrl = '',
}) {
  const stats = computeExperimentStats(samples);
  const dateDisplay = formatDisplayDateTime(createdAt);
  const modeLabel = mode === 'camera' ? 'カメラ直接撮影' : '保存動画解析';
  const sign = stats.deltaLuma > 0 ? '+' : '';

  const galleryHtml =
    snapshots.length > 0
      ? snapshots
          .map((snap) => {
            const isSpike = snap.reason === 'spike' || snap.reason === 'spike_before';
            const badgeClass = isSpike ? 'badge-spike' : 'badge-interval';
            const badgeText = escapeHtml(snap.reasonLabel || '記録');
            return `
              <figure class="snap-card">
                <img src="${snap.dataUrl}" alt="${escapeHtml(snap.timeFormatted)} キャプチャ" />
                <figcaption>
                  <div class="snap-top">
                    <strong>${escapeHtml(snap.timeFormatted)}</strong>
                    <span class="badge ${badgeClass}">${badgeText}</span>
                  </div>
                  <div class="snap-vals">
                    輝度: <b>${Number(snap.luminance).toFixed(1)}</b>
                    (R:${Number(snap.r).toFixed(0)} G:${Number(snap.g).toFixed(0)} B:${Number(snap.b).toFixed(0)})
                  </div>
                </figcaption>
              </figure>
            `;
          })
          .join('')
      : '<p class="empty-msg">キャプチャ画像はありません。</p>';

  const tableRowsHtml = [...samples]
    .sort((a, b) => a.timeSec - b.timeSec)
    .map(
      (s, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td>${Number(s.timeSec).toFixed(2)}</td>
          <td class="c-r">${Number(s.r).toFixed(1)}</td>
          <td class="c-g">${Number(s.g).toFixed(1)}</td>
          <td class="c-b">${Number(s.b).toFixed(1)}</td>
          <td><strong>${Number(s.luminance).toFixed(1)}</strong></td>
        </tr>
      `
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} - FogSense 実験レポート</title>
  <style>
    :root {
      --text: #0f172a;
      --sub: #475569;
      --border: #cbd5e1;
      --bg: #f8fafc;
      --blue: #2563eb;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", "Segoe UI", sans-serif;
      color: var(--text);
      background: var(--bg);
      line-height: 1.55;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .report-wrap {
      max-width: 960px;
      margin: 0 auto;
    }
    .header-box {
      background: #ffffff;
      border: 1px solid var(--border);
      border-top: 5px solid var(--blue);
      border-radius: 12px;
      padding: 20px 24px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      flex-wrap: wrap;
    }
    .app-kicker {
      font-size: 12px;
      font-weight: 700;
      color: var(--blue);
      letter-spacing: 0.04em;
      text-transform: uppercase;
      margin-bottom: 4px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 22px;
      line-height: 1.3;
    }
    .meta-list {
      font-size: 13px;
      color: var(--sub);
      display: flex;
      flex-wrap: wrap;
      gap: 8px 18px;
    }
    .memo-box {
      margin-top: 10px;
      padding: 8px 12px;
      background: #f1f5f9;
      border-radius: 8px;
      font-size: 13px;
      color: #334155;
    }
    .print-btn {
      padding: 10px 16px;
      font-size: 14px;
      font-weight: 600;
      color: #ffffff;
      background: var(--blue);
      border: none;
      border-radius: 8px;
      cursor: pointer;
    }
    .section {
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      margin-bottom: 18px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .section-table {
      page-break-inside: auto;
      break-inside: auto;
    }
    h2 {
      margin: 0 0 12px;
      font-size: 16px;
      border-bottom: 1px solid #e2e8f0;
      padding-bottom: 8px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
    }
    .kpi-card {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px 12px;
    }
    .kpi-label {
      display: block;
      font-size: 11px;
      color: var(--sub);
      margin-bottom: 2px;
    }
    .kpi-val {
      font-size: 18px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .chart-img {
      width: 100%;
      height: auto;
      display: block;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
    }
    .gallery-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 12px;
    }
    .snap-card {
      margin: 0;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
      background: #ffffff;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .snap-card img {
      width: 100%;
      aspect-ratio: 16 / 9;
      object-fit: cover;
      display: block;
    }
    .snap-card figcaption {
      padding: 8px 10px;
      font-size: 12px;
    }
    .snap-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 3px;
      font-variant-numeric: tabular-nums;
    }
    .badge {
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
    }
    .badge-interval { background: #f1f5f9; color: #334155; }
    .badge-spike { background: #fef3c7; color: #b45309; border: 1px solid #fde68a; }
    .snap-vals {
      font-size: 11px;
      color: var(--sub);
      font-variant-numeric: tabular-nums;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      border: 1px solid #e2e8f0;
      padding: 6px 8px;
      text-align: right;
    }
    th {
      background: #f1f5f9;
      color: #334155;
      font-weight: 700;
    }
    th:first-child, td:first-child { text-align: center; }
    tr:nth-child(even) td { background: #f8fafc; }
    .c-r { color: #dc2626; }
    .c-g { color: #059669; }
    .c-b { color: #2563eb; }
    .empty-msg { color: var(--sub); font-size: 13px; }
    @page {
      size: A4;
      margin: 12mm;
    }
    @media print {
      body { background: #ffffff; padding: 0; font-size: 10.5pt; }
      .no-print { display: none !important; }
      .header-box, .section { border-color: #cbd5e1; box-shadow: none; margin-bottom: 12px; }
      .gallery-grid { grid-template-columns: repeat(3, 1fr); }
    }
  </style>
</head>
<body>
  <div class="report-wrap">
    <header class="header-box">
      <div>
        <div class="app-kicker">FogSense Analyzer — 実験レポート</div>
        <h1>${escapeHtml(title)}</h1>
        <div class="meta-list">
          <span>実施日時: ${escapeHtml(dateDisplay)}</span>
          <span>計測方式: ${escapeHtml(modeLabel)}</span>
          <span>計測時間: ${escapeHtml(formatTime(stats.durationSec, true))} (${stats.count} 点)</span>
        </div>
        ${memo ? `<div class="memo-box">条件メモ: ${escapeHtml(memo)}</div>` : ''}
      </div>
      <button type="button" class="print-btn no-print" onclick="window.print()">印刷 / PDF保存</button>
    </header>

    <section class="section">
      <h2>1. 計測結果サマリー（平均輝度 0〜255）</h2>
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">初期値（開始時）</span>
          <span class="kpi-val">${stats.initialLuma.toFixed(1)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">終了値</span>
          <span class="kpi-val">${stats.finalLuma.toFixed(1)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">最小値 / 最大値</span>
          <span class="kpi-val">${stats.minLuma.toFixed(1)} / ${stats.maxLuma.toFixed(1)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">総変化量</span>
          <span class="kpi-val">${sign}${stats.deltaLuma.toFixed(1)}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">50%変化（半減）目安</span>
          <span class="kpi-val" style="font-size:15px;">${escapeHtml(stats.halfChangeText)}</span>
        </div>
      </div>
    </section>

    <section class="section">
      <h2>2. RGB・平均輝度の時間変化グラフ</h2>
      ${
        chartPngDataUrl
          ? `<img class="chart-img" src="${chartPngDataUrl}" alt="RGB時間変化グラフ" />`
          : '<p class="empty-msg">グラフ画像がありません。</p>'
      }
    </section>

    <section class="section">
      <h2>3. キャプチャ画像ギャラリー（定期記録・急変前後）</h2>
      <div class="gallery-grid">${galleryHtml}</div>
    </section>

    <section class="section section-table">
      <h2>4. 全計測数値データ</h2>
      <table>
        <thead>
          <tr>
            <th>No.</th>
            <th>経過時間(秒)</th>
            <th>R平均</th>
            <th>G平均</th>
            <th>B平均</th>
            <th>平均輝度</th>
          </tr>
        </thead>
        <tbody>${tableRowsHtml}</tbody>
      </table>
    </section>
  </div>
</body>
</html>`;
}

/**
 * 単体HTMLレポートを生成してダウンロードする
 * @param {Object} experimentData
 * @returns {string} 保存されたファイル名
 */
export function exportHtmlReport(experimentData) {
  if (!experimentData?.samples || experimentData.samples.length === 0) {
    throw new Error('レポートを作成する計測データがありません。');
  }
  const html = buildHtmlReportString(experimentData);
  const filename = buildSafeFilename(experimentData.title, experimentData.createdAt, 'html');
  const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}

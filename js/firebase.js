/**
 * js/firebase.js
 * Firebase Authentication（Google / メール＆パスワード）および
 * Cloud Firestore（実験結果のクラウド保存・取得・削除）モジュール
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  addDoc,
  getDocs,
  deleteDoc,
  doc,
  query,
  orderBy,
  limit,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

import { formatTime } from './media.js';

/**
 * 【要設定】Firebaseコンソール > プロジェクト設定 > マイアプリ から取得した値に置き換えてください
 */
const firebaseConfig = {
  apiKey: 'YOUR_API_KEY',
  authDomain: 'YOUR_PROJECT_ID.firebaseapp.com',
  projectId: 'YOUR_PROJECT_ID',
  storageBucket: 'YOUR_PROJECT_ID.firebasestorage.app',
  messagingSenderId: 'YOUR_MESSAGING_SENDER_ID',
  appId: 'YOUR_APP_ID',
};

const EXPERIMENTS_COLLECTION = 'experiments';

let app = null;
let auth = null;
let db = null;
let googleProvider = null;

/**
 * firebaseConfig が初期値のプレースホルダーから書き換えられているか確認する
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  return (
    Boolean(firebaseConfig.apiKey) &&
    firebaseConfig.apiKey !== 'YOUR_API_KEY' &&
    Boolean(firebaseConfig.projectId) &&
    firebaseConfig.projectId !== 'YOUR_PROJECT_ID'
  );
}

/**
 * Firebaseアプリ・Auth・Firestoreを遅延初期化する
 */
function ensureFirebaseInitialized() {
  if (!isFirebaseConfigured()) {
    throw new Error(
      'Firebaseの設定（firebaseConfig）が未入力です。js/firebase.js にご自身のプロジェクト設定を貼り付けてください。'
    );
  }
  if (!app) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
  }
  return { app, auth, db };
}

/**
 * ログイン状態の監視を開始する
 * @param {(user: import('firebase/auth').User | null, configError?: Error) => void} callback
 * @returns {() => void} unsubscribe関数
 */
export function observeAuthState(callback) {
  if (!isFirebaseConfigured()) {
    callback(
      null,
      new Error('Firebase設定が未完了です（js/firebase.js の firebaseConfig を設定してください）。')
    );
    return () => {};
  }

  const { auth: authInstance } = ensureFirebaseInitialized();
  return onAuthStateChanged(authInstance, (user) => {
    callback(user, null);
  });
}

/**
 * 現在ログイン中のユーザーを返す
 */
export function getCurrentUser() {
  if (!auth) return null;
  return auth.currentUser;
}

/**
 * Googleアカウントでログインする
 */
export async function loginWithGoogle() {
  const { auth: authInstance } = ensureFirebaseInitialized();
  try {
    const result = await signInWithPopup(authInstance, googleProvider);
    return result.user;
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * メールアドレスとパスワードでログインする
 * @param {string} email
 * @param {string} password
 */
export async function loginWithEmail(email, password) {
  const cleanEmail = String(email || '').trim();
  const cleanPass = String(password || '');
  if (!cleanEmail || !cleanPass) {
    throw new Error('メールアドレスとパスワードを入力してください。');
  }

  const { auth: authInstance } = ensureFirebaseInitialized();
  try {
    const result = await signInWithEmailAndPassword(authInstance, cleanEmail, cleanPass);
    return result.user;
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * ログアウトする
 */
export async function logout() {
  if (!auth) return;
  try {
    await signOut(auth);
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * 画像DataURLをFirestore保存用に軽量サムネイル（長辺360px・低容量JPEG）へ縮小する
 * @param {string} dataUrl
 * @param {number} [maxWidth=360]
 * @param {number} [quality=0.62]
 * @returns {Promise<string>}
 */
function compressImageDataUrl(dataUrl, maxWidth = 360, quality = 0.62) {
  return new Promise((resolve) => {
    if (!dataUrl || typeof dataUrl !== 'string') {
      resolve('');
      return;
    }
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxWidth / Math.max(img.width, img.height));
      const w = Math.max(80, Math.round(img.width * scale));
      const h = Math.max(45, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve('');
    img.src = dataUrl;
  });
}

/**
 * スナップショット配列から代表枚数（最大6枚）を優先抽出して縮小する
 * 急変時・最初・最後の画像を優先して残す
 */
async function prepareCompactSnapshots(snapshots = [], maxCount = 6) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return [];

  let selected = [];
  if (snapshots.length <= maxCount) {
    selected = snapshots;
  } else {
    const pickedIndexes = new Set([0, snapshots.length - 1]);
    // 急変前後を優先追加
    snapshots.forEach((s, idx) => {
      if (pickedIndexes.size < maxCount && (s.reason === 'spike' || s.reason === 'spike_before')) {
        pickedIndexes.add(idx);
      }
    });
    // まだ枠があれば等間隔で補完
    const step = (snapshots.length - 1) / Math.max(1, maxCount - 1);
    for (let i = 0; i < snapshots.length && pickedIndexes.size < maxCount; i += Math.max(1, Math.floor(step))) {
      pickedIndexes.add(i);
    }
    selected = [...pickedIndexes].sort((a, b) => a - b).map((idx) => snapshots[idx]);
  }

  const results = [];
  for (const snap of selected) {
    const thumbUrl = await compressImageDataUrl(snap.dataUrl, 360, 0.62);
    results.push({
      id: snap.id || `snap_${snap.timeSec}`,
      timeSec: Number(Number(snap.timeSec).toFixed(2)),
      timeFormatted: snap.timeFormatted || formatTime(snap.timeSec, true),
      reason: snap.reason || 'interval',
      reasonLabel: snap.reasonLabel || '記録',
      r: Number(Number(snap.r).toFixed(1)),
      g: Number(Number(snap.g).toFixed(1)),
      b: Number(Number(snap.b).toFixed(1)),
      luminance: Number(Number(snap.luminance).toFixed(1)),
      dataUrl: thumbUrl,
    });
  }
  return results;
}

/**
 * 実験データをCloud Firestoreへ保存する（動画ファイル本体は保存せず数値＋縮小サムネイルのみ保存）
 * @param {Object} experimentData
 * @returns {Promise<{id: string, snapshotCount: number}>}
 */
export async function saveExperimentToCloud({
  title,
  memo = '',
  mode = 'video',
  createdAt = new Date(),
  roi = [],
  samples = [],
  snapshots = [],
}) {
  const { auth: authInstance, db: dbInstance } = ensureFirebaseInitialized();
  const user = authInstance.currentUser;
  if (!user) {
    throw new Error('クラウドに保存するにはログインが必要です。');
  }
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('保存する計測データがありません。');
  }

  // Firestoreの1ドキュメント上限(1MB)とSpark無料枠を節約するため数値を丸め、サムネイルも縮小
  const compactSamples = samples.map((s) => ({
    t: Number(Number(s.timeSec).toFixed(2)),
    r: Number(Number(s.r).toFixed(1)),
    g: Number(Number(s.g).toFixed(1)),
    b: Number(Number(s.b).toFixed(1)),
    l: Number(Number(s.luminance).toFixed(1)),
  }));

  const compactSnapshots = await prepareCompactSnapshots(snapshots, 6);
  const first = compactSamples[0];
  const last = compactSamples[compactSamples.length - 1];

  const payload = {
    title: String(title || '').trim() || '無題の実験',
    memo: String(memo || '').trim(),
    mode: mode === 'camera' ? 'camera' : 'video',
    durationSec: last ? last.t : 0,
    sampleCount: compactSamples.length,
    roi: Array.isArray(roi)
      ? roi.map((p) => ({
          u: Number(Number(p.u).toFixed(4)),
          v: Number(Number(p.v).toFixed(4)),
        }))
      : [],
    samples: compactSamples,
    snapshots: compactSnapshots,
    summary: {
      initialLuma: first ? first.l : 0,
      finalLuma: last ? last.l : 0,
      deltaLuma: first && last ? Number((last.l - first.l).toFixed(1)) : 0,
    },
    authorUid: user.uid,
    authorEmail: user.email || '',
    authorName: user.displayName || (user.email ? user.email.split('@')[0] : '研究メンバー'),
    clientCreatedAtIso: (createdAt instanceof Date ? createdAt : new Date()).toISOString(),
    createdAt: serverTimestamp(),
  };

  try {
    const docRef = await addDoc(collection(dbInstance, EXPERIMENTS_COLLECTION), payload);
    return {
      id: docRef.id,
      snapshotCount: compactSnapshots.length,
    };
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * Firestoreから過去の実験データ一覧を新しい順に取得する
 * @param {number} [maxItems=30]
 * @returns {Promise<Array>}
 */
export async function fetchCloudExperiments(maxItems = 30) {
  const { auth: authInstance, db: dbInstance } = ensureFirebaseInitialized();
  if (!authInstance.currentUser) {
    throw new Error('クラウドデータの取得にはログインが必要です。');
  }

  try {
    const q = query(
      collection(dbInstance, EXPERIMENTS_COLLECTION),
      orderBy('createdAt', 'desc'),
      limit(maxItems)
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map((docSnap) => {
      const data = docSnap.data() || {};
      const createdDate =
        data.createdAt && typeof data.createdAt.toDate === 'function'
          ? data.createdAt.toDate()
          : data.clientCreatedAtIso
          ? new Date(data.clientCreatedAtIso)
          : new Date();

      const restoredSamples = Array.isArray(data.samples)
        ? data.samples.map((s) => {
            const timeSec = Number(s.t ?? s.timeSec ?? 0);
            return {
              timeSec,
              timeFormatted: formatTime(timeSec, true),
              r: Number(s.r ?? 0),
              g: Number(s.g ?? 0),
              b: Number(s.b ?? 0),
              luminance: Number(s.l ?? s.luminance ?? 0),
              pixelCount: 0,
            };
          })
        : [];

      return {
        id: docSnap.id,
        title: data.title || '無題の実験',
        memo: data.memo || '',
        mode: data.mode || 'video',
        createdAt: createdDate,
        authorName: data.authorName || data.authorEmail || '不明',
        authorEmail: data.authorEmail || '',
        durationSec: Number(data.durationSec ?? 0),
        sampleCount: restoredSamples.length,
        roi: Array.isArray(data.roi) ? data.roi : [],
        samples: restoredSamples,
        snapshots: Array.isArray(data.snapshots) ? data.snapshots : [],
        summary: data.summary || null,
      };
    });
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * Firestoreから指定の実験ドキュメントを削除する
 * @param {string} docId
 */
export async function deleteCloudExperiment(docId) {
  const { auth: authInstance, db: dbInstance } = ensureFirebaseInitialized();
  if (!authInstance.currentUser) {
    throw new Error('削除するにはログインが必要です。');
  }
  try {
    await deleteDoc(doc(dbInstance, EXPERIMENTS_COLLECTION, docId));
  } catch (err) {
    throw new Error(translateFirebaseError(err));
  }
}

/**
 * Firebaseの英語エラーコードを分かりやすい日本語メッセージへ変換する
 */
function translateFirebaseError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-email':
      return 'メールアドレスの形式が正しくありません。';
    case 'auth/user-disabled':
      return 'このアカウントは無効化されています。';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'メールアドレスまたはパスワードが間違っています。';
    case 'auth/too-many-requests':
      return 'ログイン試行回数が多すぎます。しばらく待ってからやり直してください。';
    case 'auth/popup-closed-by-user':
      return 'Googleログイン画面が閉じられました。';
    case 'auth/popup-blocked':
      return 'ポップアップがブロックされました。ブラウザ設定で許可するか、メールアドレスでログインしてください。';
    case 'auth/unauthorized-domain':
      return 'このURL（ドメイン）はFirebaseで許可されていません。Firebaseコンソールの「承認済みドメイン」に追加してください。';
    case 'permission-denied':
    case 'firestore/permission-denied':
      return 'アクセス権限がありません。許可された研究メンバーのアカウントでログインしているか確認してください。';
    case 'unavailable':
      return 'ネットワークに接続できません。通信状況を確認してください。';
    default:
      return err?.message || 'Firebaseとの通信中にエラーが発生しました。';
  }
}

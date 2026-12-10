const DB_NAME = 'YMM4_Web_Editor_DB';
const DB_VERSION = 3;
const STORE_ASSETS = 'assets';
const STORE_EXPORT_CHUNKS = 'exportChunks';
const STORE_EXPORT_CLUSTERS = 'exportClusters';
const STORE_CUSTOM_FONTS = 'customFonts';
let cachedDBPromise = null;

function openDB() {
  if (cachedDBPromise) return cachedDBPromise;
  cachedDBPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      cachedDBPromise = null;
      reject(new Error("IndexedDB is not supported in this environment."));
      return;
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_ASSETS)) {
          db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_EXPORT_CHUNKS)) {
          const chunks = db.createObjectStore(STORE_EXPORT_CHUNKS, { keyPath: 'id' });
          chunks.createIndex('byExportOrder', ['exportId', 'pts', 'sequence'], { unique: false });
          chunks.createIndex('byExportId', 'exportId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_EXPORT_CLUSTERS)) {
          const clusters = db.createObjectStore(STORE_EXPORT_CLUSTERS, { keyPath: 'id' });
          clusters.createIndex('byExportSequence', ['exportId', 'sequence'], { unique: false });
          clusters.createIndex('byExportId', 'exportId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CUSTOM_FONTS)) {
          db.createObjectStore(STORE_CUSTOM_FONTS, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); cachedDBPromise = null; };
        resolve(db);
      };
      request.onerror = () => {
        cachedDBPromise = null;
        reject(request.error || new Error("IndexedDB open error"));
      };
      request.onblocked = () => console.warn('IndexedDBの更新が別タブによって待機しています。');
    } catch (err) {
      cachedDBPromise = null;
      reject(err);
    }
  });
  return cachedDBPromise;
}

async function saveAssetToDB(assetObj) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ASSETS, 'readwrite');
      tx.objectStore(STORE_ASSETS).put({
        id: assetObj.id, name: assetObj.name, type: assetObj.type,
        blob: assetObj.blob, duration: assetObj.duration
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('素材の保存に失敗しました。'));
      tx.onabort = () => reject(tx.error || new Error('素材の保存が中断されました。'));
    });
  } catch (err) {
    console.warn("IndexedDBへの保存が制限されています（file://環境など）:", err);
  }
}

async function saveAssetsBatchToDB(assetObjects) {
  const list = Array.from(assetObjects || []).filter(asset => asset && asset.id && asset.blob);
  if (!list.length) return;
  try {
    const db = await openDB();
    // 巨大な一括ドロップでも1トランザクションにBlobを詰め込みすぎないよう、10件ずつ保存。
    for (let offset = 0; offset < list.length; offset += 10) {
      const batch = list.slice(offset, offset + 10);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_ASSETS, 'readwrite');
        const store = tx.objectStore(STORE_ASSETS);
        batch.forEach(asset => store.put({ id: asset.id, name: asset.name, type: asset.type, blob: asset.blob, duration: asset.duration }));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('素材の一括保存に失敗しました。'));
        tx.onabort = () => reject(tx.error || new Error('素材の一括保存が中断されました。'));
      });
    }
  } catch (error) {
    console.warn('素材一括保存に失敗したため、個別保存へ切り替えます:', error);
    for (const asset of list) await saveAssetToDB(asset);
  }
}

async function getAllAssetsFromDB() {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ASSETS, 'readonly');
      const req = tx.objectStore(STORE_ASSETS).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error || new Error('素材一覧の取得に失敗しました。'));
    });
  } catch (err) {
    console.warn('IndexedDBから素材一覧を取得できませんでした:', err);
    return [];
  }
}

async function getAllAssetMetadataFromDB() {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ASSETS, 'readonly');
      const records = [];
      const request = tx.objectStore(STORE_ASSETS).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value || {};
        records.push({ id: value.id, name: value.name, type: value.type, duration: value.duration, size: value.blob?.size || 0 });
        cursor.continue();
      };
      request.onerror = () => reject(request.error || new Error('素材一覧の取得に失敗しました。'));
      tx.oncomplete = () => resolve(records);
      tx.onerror = () => reject(tx.error || new Error('素材一覧の取得に失敗しました。'));
    });
  } catch (err) {
    console.warn('IndexedDBから素材一覧を取得できませんでした:', err);
    return [];
  }
}

async function deleteAssetsFromDB(ids) {
  const uniqueIds = Array.from(new Set(ids || []));
  if (!uniqueIds.length) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    const store = tx.objectStore(STORE_ASSETS);
    uniqueIds.forEach(id => store.delete(id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('素材の一括削除に失敗しました。'));
    tx.onabort = () => reject(tx.error || new Error('素材の一括削除が中断されました。'));
  });
}

async function getAssetFromDB(id) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ASSETS, 'readonly');
      const req = tx.objectStore(STORE_ASSETS).get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("IndexedDBからの読み込みが制限されています:", err);
    return null;
  }
}

async function deleteAssetFromDB(id) {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ASSETS, 'readwrite');
      tx.objectStore(STORE_ASSETS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('素材の削除に失敗しました。'));
    });
  } catch (err) {
    console.warn("IndexedDBからの削除が制限されています:", err);
  }
}

async function saveExportChunksBatchToDB(records) {
  if (!records || records.length === 0) return;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXPORT_CHUNKS, 'readwrite');
    const store = tx.objectStore(STORE_EXPORT_CHUNKS);
    for (const record of records) store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('書き出しチャンクのDB保存に失敗しました。'));
    tx.onabort = () => reject(tx.error || new Error('書き出しチャンクの保存が中断されました。'));
  });
}

async function clearExportSessionFromDB(exportId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_EXPORT_CHUNKS, STORE_EXPORT_CLUSTERS], 'readwrite');
    for (const storeName of [STORE_EXPORT_CHUNKS, STORE_EXPORT_CLUSTERS]) {
      const store = tx.objectStore(storeName);
      const req = store.index('byExportId').openCursor(IDBKeyRange.only(exportId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) { cursor.delete(); cursor.continue(); }
      };
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('一時データの削除に失敗しました。'));
    tx.onabort = () => reject(tx.error || new Error('一時データの削除が中断されました。'));
  });
}

async function createWebMBlobFromExportDB(exportId, shouldCancel = null) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXPORT_CLUSTERS, 'readonly');
    const req = tx.objectStore(STORE_EXPORT_CLUSTERS).index('byExportSequence')
      .openCursor(IDBKeyRange.bound([exportId, -10], [exportId, Number.MAX_SAFE_INTEGER]));
    const parts = [];
    req.onsuccess = () => {
      if (shouldCancel && shouldCancel()) {
        try { tx.abort(); } catch (_) {}
        reject(Object.assign(new Error('書き出しがキャンセルされました。'), { name: 'AbortError' }));
        return;
      }
      const cursor = req.result;
      if (!cursor) return;
      const record = cursor.value;
      if (record && record.blob) parts.push(record.blob);
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('完成データの読み込みに失敗しました。'));
    tx.oncomplete = () => {
      if (parts.length < 4) {
        reject(new Error('完成したWebMデータが見つかりません。'));
        return;
      }
      resolve(new Blob(parts, { type: 'video/webm' }));
    };
    tx.onerror = () => reject(tx.error || new Error('完成データの読み込みに失敗しました。'));
  });
}


// ユーザーが追加したフォントをfile://環境でも保持する。
async function saveCustomFontToDB(record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_FONTS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('フォントの保存に失敗しました。'));
    tx.onabort = () => reject(tx.error || new Error('フォントの保存が中断されました。'));
  });
}

async function getAllCustomFontsFromDB() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readonly');
    const req = tx.objectStore(STORE_CUSTOM_FONTS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error || new Error('フォント一覧の読み込みに失敗しました。'));
  });
}

async function deleteCustomFontFromDB(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CUSTOM_FONTS, 'readwrite');
    tx.objectStore(STORE_CUSTOM_FONTS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('フォントの削除に失敗しました。'));
  });
}

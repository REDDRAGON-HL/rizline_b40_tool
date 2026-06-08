const OUTPUT_REPORT_SUFFIX = "_rks_report.json";
const EPS = 1e-6;
const TRACK_RE = /\.\d+$/;

let songsData = null;
let trackMapping = null;
let constOverrides = {};

function normalize(s) {
    return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function decodeHtmlEntities(str) {
    if (!str) return str;
    const textarea = document.createElement('textarea');
    textarea.innerHTML = str;
    return textarea.value;
}

function stripTrackPrefix(trackId) {
    return trackId.startsWith("track.") ? trackId.slice(6) : trackId;
}

function assetTitle(trackId) {
    let s = stripTrackPrefix(trackId);
    s = s.replace(TRACK_RE, '');
    const parts = s.split(".");
    return parts.length > 0 ? parts[0] : s;
}

function recordKey(trackId, diff) {
    return `${trackId}|${diff}`;
}

function parseFloatValue(s) {
    let t = String(s).trim().replace(/,/g, '');
    if (t.endsWith("+")) {
        t = t.slice(0, -1);
    }
    if (!t) return 0.0;
    return parseFloat(t) || 0.0;
}

function parseIntValue(s) {
    return Math.round(parseFloatValue(s));
}

function chartConst(trackId, diff, fallback, overrides) {
    const keys = [recordKey(trackId, diff), recordKey(stripTrackPrefix(trackId), diff)];
    for (const key of keys) {
        if (key in overrides) {
            return overrides[key];
        }
    }
    return fallback;
}

function computeH(mH, diff) {
    if (mH <= 0) return 0;
    let k = 0.98;
    if (diff === "EZ") k = 0.5;
    else if (diff === "HD") k = 0.9;
    if ((1 - k) * mH > 5) {
        return Math.ceil(k * mH - 1e-12);
    }
    return mH - 5;
}

function getAccRKS(cr) {
    if (cr >= 119.9999) return 10.5;
    if (cr >= 118) return 10.2;
    if (cr >= 116) return 9.9;
    if (cr >= 114) return 9.6;
    if (cr >= 112) return 9.3;
    if (cr >= 110) return 9.0;
    if (cr >= 105) return 8.25;
    if (cr >= 100) return 7.5;
    if (cr >= 95) return 6.75;
    if (cr >= 90) return 6.0;
    if (cr >= 80) return 4.5;
    if (cr >= 70) return 3.0;
    if (cr >= 60) return 1.5;
    return 0.0;
}

function rksFloat32Matches(a, b) {
    return Float32Array.from([a])[0] === Float32Array.from([b])[0];
}

function integrality(c, h, rks, acc) {
    if (c <= 0 || h <= 0) return [0.0, false];
    const x = h * (11 * c + acc - rks) / c;
    const nearest = Math.round(x);
    const ok = Math.abs(x - nearest) <= EPS && x >= -EPS && x <= h + EPS;
    return [x, ok];
}

function scoreRizPerfect(score) {
    const mP = Math.round((score - 1000000) / 100);
    return mP < 0 ? 0.0 : mP;
}

function expectedRKSIfHitFull(c, h, score, acc, observed) {
    if (c <= 0 || h <= 0 || score <= 0) return [0.0, false, false];
    const mP = scoreRizPerfect(score);
    const q = Math.min(mP, h);
    const expected = 10 * c + acc + c * q / h;
    return [expected, true, rksFloat32Matches(expected, observed)];
}

function rowToJsonItem(slot, r) {
    return {
        slot: slot,
        srcRank: r.sourceRank,
        rks: r.rks,
        diff: r.diff,
        const: r.const,
        title: r.title,
        ahStatus: r.ahStatus || 0,
        score: r.score
    };
}

function buildReportPayload(special5, ordinary35, overflow, avatarId = "", avatarPos = null, username = "", bioId1 = "", bioId2 = "", layoutId = "", backgroundId = "") {
    return {
        ah5: special5.map((r, i) => rowToJsonItem(i + 1, r)),
        b35: ordinary35.map((r, i) => rowToJsonItem(i + 1, r)),
        overflow: overflow.map((r, i) => rowToJsonItem(i + 36, r)),
        username: username || "",
        avatar: avatarId ? {
            id: avatarId,
            pos: avatarPos || { x: 0, y: 0, z: 50 }
        } : null,
        bioId1: bioId1 || "",
        bioId2: bioId2 || "",
        layoutId: layoutId || "",
        backgroundId: backgroundId || ""
    };
}

function buildRecords(data, songs, trackMapping, constOverrides) {
    const songsByNorm = {};
    for (const row of songs) {
        for (const key of [row.Page || "", row.Title || ""]) {
            const n = normalize(key);
            if (n) songsByNorm[n] = row;
        }
    }

    const addAlias = (alias, title) => {
        for (const row of songs) {
            if (row.Title === title || row.Page === title) {
                songsByNorm[alias] = row;
                return;
            }
        }
    };

    addAlias("houkagooverdrive", "Houkago OVERDRIVE!!!!! (Game ver.)");
    addAlias("linklins", "LINK x LIN＃S");
    addAlias("swingsweettweedance", "Swing Sweet Twee Dance feat. ななきなな");
    addAlias("bamboo", "竹");

    const songsByAssetId = {};
    for (const [title, info] of Object.entries(trackMapping)) {
        if (typeof title !== 'string') continue;
        const song = songsByNorm[normalize(title)];
        if (song && info && info.id) {
            songsByAssetId[info.id] = song;
        }
    }

    const bestByKey = {};
    for (const b of data.myBest) {
        bestByKey[recordKey(b.trackAssetId, b.difficultyClassName)] = b;
    }

    const records = [];
    const missing = [];

    for (let idx = 0; idx < data.levels.length; idx++) {
        const level = data.levels[idx];
        const key = recordKey(level.trackId, level.difficultyClassName);
        const best = bestByKey[key];

        if (!best) {
            throw new Error(`missing myBest record for ${level.trackId} ${level.difficultyClassName}`);
        }

        const assetId = stripTrackPrefix(level.trackId);
        const assetName = assetTitle(level.trackId);

        let song = songsByAssetId[assetId];
        if (!song) song = songsByNorm[normalize(assetName)];
        if (!song) {
            missing.push(`#${idx + 1} ${level.trackId} (${assetName})`);
            continue;
        }

        const diff = level.difficultyClassName;
        const c = chartConst(level.trackId, diff, parseFloatValue(song[`${diff} Lv`]), constOverrides);
        const maxHit = parseIntValue(song[`${diff} Hit`]);
        const maxScore = parseIntValue(song[`${diff} Score`]);
        let rizHit = parseIntValue(song[`${diff} RizHit`]);
        if (rizHit === 0 && maxScore >= 1000000) {
            rizHit = Math.round((maxScore - 1000000) / 100);
        }

        const h = computeH(rizHit, diff);
        const acc = getAccRKS(best.completeRate);

        const [x, intPass] = integrality(c, h, level.rks, acc);
        const [expected, expectedKnown, expectedMatches] = expectedRKSIfHitFull(c, h, best.score, acc, level.rks);

        const confirmedAH = maxHit > 0 && rizHit === maxHit;
        const hitFullCompatible = intPass || (expectedKnown && expectedMatches);
        const ahStatus = confirmedAH ? 1 : (hitFullCompatible ? 2 : 0);

        records.push({
            sourceRank: idx + 1,
            trackId: level.trackId,
            title: decodeHtmlEntities(song.Title) || "",
            artist: decodeHtmlEntities(song.Artist) || "",
            diff: diff,
            rks: level.rks,
            score: best.score,
            completeRate: best.completeRate,
            isFullCombo: best.isFullCombo,
            isClear: best.isClear,
            const: c,
            maxHit: maxHit,
            rizHit: rizHit,
            h: h,
            accRKS: acc,
            integralityX: x,
            integralityPass: intPass,
            expectedRKS: expected,
            expectedRKSKnown: expectedKnown,
            expectedRKSMatches: expectedMatches,
            ahStatus: ahStatus,
            hitFullCompatible: hitFullCompatible,
            noMissCandidate: confirmedAH || hitFullCompatible
        });
    }

    return [records, missing];
}

function selectTop40(records) {
    const byRks = [...records].sort((a, b) => b.rks - a.rks);

    const confirmedAH = byRks.filter(r => r.ahStatus === 1);
    const possibleAH = byRks.filter(r => r.ahStatus === 2);

    const candidates = [];
    const selected = new Set();

    for (const r of confirmedAH) {
        if (candidates.length >= 5) break;
        const key = recordKey(r.trackId, r.diff);
        if (!selected.has(key)) {
            candidates.push(r);
            selected.add(key);
        }
    }

    for (const r of possibleAH) {
        if (candidates.length >= 5) break;
        const key = recordKey(r.trackId, r.diff);
        if (!selected.has(key)) {
            candidates.push(r);
            selected.add(key);
        }
    }

    candidates.sort((a, b) => b.rks - a.rks);

    const ordinary = [];
    const overflow = [];

    for (const r of byRks) {
        if (selected.has(recordKey(r.trackId, r.diff))) continue;
        if (ordinary.length < 35) {
            ordinary.push(r);
        } else if (overflow.length < 10) {
            overflow.push(r);
        } else {
            break;
        }
    }

    return [candidates, ordinary, overflow];
}

async function fetchSongsTable() {
    const fields = ["_pageName=Page", "Title", "Artist"];
    for (const suffix of ["Lv", "Hit", "Score", "RizHit"]) {
        for (const diff of ["EZ", "HD", "IN", "AT", "SP"]) {
            fields.push(`${diff}_${suffix}`);
        }
    }

    const form = new URLSearchParams({
        action: "cargoquery",
        tables: "Songs",
        fields: fields.join(","),
        limit: "500",
        format: "json"
    });

    const resp = await fetch("https://rizwiki.cn/api.php", {
        method: "POST",
        headers: {
            "User-Agent": "rizwiki",
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept-Encoding": "identity"
        },
        body: form.toString()
    });

    if (!resp.ok) {
        throw new Error(`HTTP status ${resp.status}`);
    }

    const decoded = await resp.json();
    if (decoded.error) {
        throw new Error(`rizwiki api error ${decoded.error.code}: ${decoded.error.info}`);
    }

    const rows = [];
    for (const item of decoded.cargoquery || []) {
        const row = { ...item.title };
        row.Page = decodeURIComponent(row.Page);
        row.Title = decodeURIComponent(row.Title);
        rows.push(row);
    }
    return rows;
}

async function fetchTrackMapping() {
    const resp = await fetch("https://rizwiki.cn/wiki/Track_mapping.json?action=raw", {
        method: "GET",
        headers: {
            "User-Agent": "rizwiki",
            "Accept-Encoding": "identity"
        }
    });

    if (!resp.ok) {
        throw new Error(`HTTP status ${resp.status}`);
    }

    const decoded = await resp.json();
    const idToTitle = {};
    for (const [title, entry] of Object.entries(decoded)) {
        const tid = String(entry.id || "");
        if (tid) {
            idToTitle[tid] = decodeHtmlEntities(decodeURIComponent(title));
        }
    }
    return idToTitle;
}

function loadLocalFile(path) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', path, true);
        xhr.onload = function () {
            if (xhr.status === 200 || (xhr.status === 0 && xhr.responseText)) {
                try {
                    resolve(JSON.parse(xhr.responseText));
                } catch (e) {
                    reject(e);
                }
            } else {
                reject(new Error(`HTTP status ${xhr.status}`));
            }
        };
        xhr.onerror = function () {
            reject(new Error('Network error'));
        };
        xhr.ontimeout = function () {
            reject(new Error('Timeout'));
        };
        xhr.timeout = 5000;
        xhr.send();
    });
}

async function fetchFromAPI(action) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', `api.php?action=${action}`, true);
        xhr.onload = function () {
            if (xhr.status === 200) {
                try {
                    const data = JSON.parse(xhr.responseText);
                    if (data.error) {
                        reject(new Error(data.error));
                    } else {
                        resolve(data);
                    }
                } catch (e) {
                    reject(e);
                }
            } else {
                reject(new Error(`HTTP status ${xhr.status}`));
            }
        };
        xhr.onerror = function () {
            reject(new Error('Network error'));
        };
        xhr.timeout = 30000;
        xhr.ontimeout = function () {
            reject(new Error('Timeout'));
        };
        xhr.send();
    });
}

async function loadData() {
    try {
        const [songs, mapping] = await Promise.all([
            fetchFromAPI('songs'),
            fetchFromAPI('mapping')
        ]);

        songsData = songs;
        trackMapping = mapping;
        console.log("数据加载成功");
        return true;
    } catch (err) {
        console.log(`API加载失败，尝试读取本地缓存: ${err.message}`);
        try {
            songsData = await loadLocalFile('cache/songs_cargoquery.json');
            trackMapping = await loadLocalFile('cache/track_mapping.json');
            console.log("数据加载成功（本地缓存）");
            return true;
        } catch (cacheErr) {
            console.error(`本地缓存加载失败: ${cacheErr.message}`);
            return false;
        }
    }
}

function processUserData(rawData) {
    if (!songsData) {
        throw new Error('数据尚未加载完成');
    }

    const levelsRaw = rawData.levelsRks || [];
    if (!levelsRaw.length) {
        throw new Error("levelsRks is empty or missing");
    }

    const myBest = (rawData.myBest || []).map(item => ({
        trackAssetId: String(item.trackAssetId || ""),
        difficultyClassName: String(item.difficultyClassName || ""),
        score: parseIntValue(item.score || 0),
        completeRate: parseFloatValue(item.completeRate || 0),
        isFullCombo: Boolean(item.isFullCombo),
        isClear: Boolean(item.isClear)
    }));

    const levels = levelsRaw.map(item => ({
        trackId: String(item.trackId || ""),
        difficultyClassName: String(item.difficultyClassName || ""),
        rks: parseFloatValue(item.rks || 0)
    }));

    const avatarId = String(rawData.rizcard?.avatarId || rawData.avatarId || "");
    const avatarPos = rawData.rizcard?.avatarPos || rawData.avatarPos || { x: 0, y: 0, z: 50 };
    const username = String(rawData.username || "");
    const bioId1 = String(rawData.rizcard?.bioId1 || rawData.bioId1 || "");
    const bioId2 = String(rawData.rizcard?.bioId2 || rawData.bioId2 || "");
    const layoutId = String(rawData.rizcard?.layoutId || rawData.layoutId || "");
    const backgroundId = String(rawData.rizcard?.backgroundId || rawData.backgroundId || "");

    const userData = {
        myBest,
        levels,
        totalRks: parseFloatValue(rawData.totalRks || 0),
        avatarId,
        avatarPos,
        username,
        bioId1,
        bioId2,
        layoutId,
        backgroundId
    };

    const songsArray = songsData.cargoquery || songsData;
    const [records, missing] = buildRecords(userData, songsArray, trackMapping || {}, constOverrides);

    if (missing.length > 0) {
        console.log("警告：存在未匹配的曲目：");
        for (const item of missing) {
            console.log(`  ${item}`);
        }
    }

    const [special5, ordinary35, overflow] = selectTop40(records);
    const payload = buildReportPayload(special5, ordinary35, overflow, avatarId, avatarPos, username, bioId1, bioId2, layoutId, backgroundId);

    return payload;
}

async function refreshData() {
    try {
        const result = await fetchFromAPI('refresh');
        if (result.success) {
            songsData = await fetchFromAPI('songs');
            trackMapping = await fetchFromAPI('mapping');
            console.log(`数据刷新成功: ${result.songs_count} 首曲目, ${result.mapping_count} 个映射`);
            return result;
        }
    } catch (err) {
        console.error(`数据刷新失败: ${err.message}`);
        throw err;
    }
}

let imageDownloadQueue = [];
let isDownloadingImages = false;

async function findMissingImages() {
    try {
        const response = await fetchFromAPI('find_missing_images');
        return response;
    } catch (err) {
        console.error('[Image Download] Failed to find missing images:', err);
        return { success: false, error: err.message };
    }
}

async function downloadImage(key, title) {
    try {
        const response = await fetch('api.php', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                action: 'download_image',
                key: key,
                title: title
            })
        });

        const data = await response.json();
        return data;
    } catch (err) {
        console.error('[Image Download] Failed to download image:', err);
        return { success: false, key, title, error: err.message };
    }
}

async function startImageDownload(onProgress, onComplete, onError) {
    if (isDownloadingImages) {
        if (onError) onError('Image download already in progress');
        return;
    }

    isDownloadingImages = true;

    try {
        const findResult = await findMissingImages();
        if (!findResult.success) {
            isDownloadingImages = false;
            if (onError) onError(findResult.error);
            return;
        }

        const missing = findResult.missing || [];
        if (missing.length === 0) {
            isDownloadingImages = false;
            if (onComplete) onComplete({ success: true, message: 'No missing images to download' });
            return;
        }

        if (onProgress) onProgress({ type: 'start', total: missing.length });

        const results = [];
        let successCount = 0;
        let failedCount = 0;

        for (let i = 0; i < missing.length; i++) {
            const item = missing[i];
            const result = await downloadImage(item.key, item.title);
            results.push(result);

            if (result.success) {
                successCount++;
            } else {
                failedCount++;
            }

            if (onProgress) {
                onProgress({
                    type: 'progress',
                    current: i + 1,
                    total: missing.length,
                    title: item.title,
                    result: result
                });
            }

            await new Promise(resolve => setTimeout(resolve, 300));
        }

        isDownloadingImages = false;

        if (onComplete) {
            onComplete({
                success: true,
                results: results,
                success_count: successCount,
                failed_count: failedCount,
                total: missing.length
            });
        }

    } catch (err) {
        isDownloadingImages = false;
        console.error('[Image Download] Error during download:', err);
        if (onError) onError(err.message);
    }
}

window.Rizb40Tool = {
    loadData,
    refreshData,
    processUserData,
    findMissingImages,
    downloadImage,
    startImageDownload,
    get isReady() { return songsData !== null; },
    get isDownloadingImages() { return isDownloadingImages; }
};
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const DIFF_SIZE_FALLBACK_THRESHOLD = 300_000;

function canonicalizeEntries(entries) {
    if (!Array.isArray(entries)) {
        throw new Error('card_data.json must be a JSON array');
    }
    return entries
        .map((c) => ({
            id: Number(c.id),
            name: String(c.name),
            phash: String(c.phash),
            card_type: String(c.card_type),
        }))
        .sort((a, b) => a.id - b.id);
}

function groupById(entries) {
    const map = new Map();
    for (const entry of entries) {
        let group = map.get(entry.id);
        if (!group) {
            group = [];
            map.set(entry.id, group);
        }
        group.push(entry);
    }
    return map;
}

export function computeCardDataDiff(baseEntries, targetEntries, meta) {
    const baseById = groupById(baseEntries);
    const targetById = groupById(targetEntries);

    const removedIds = [];
    const upserts = [];

    for (const id of baseById.keys()) {
        if (!targetById.has(id)) {
            removedIds.push(id);
        }
    }
    removedIds.sort((a, b) => a - b);

    for (const [id, targetGroup] of targetById.entries()) {
        const baseGroup = baseById.get(id);
        if (!baseGroup || JSON.stringify(baseGroup) !== JSON.stringify(targetGroup)) {
            for (const item of targetGroup) {
                upserts.push(item);
            }
        }
    }
    upserts.sort((a, b) => a.id - b.id);

    const targetJson = JSON.stringify(targetEntries);
    const targetSha256 = crypto.createHash('sha256').update(targetJson, 'utf8').digest('hex');
    const targetHash = targetSha256.slice(0, 16);

    return {
        schema: 1,
        baseVersion: meta.baseVersion,
        baseSha256: meta.baseSha256,
        targetHash,
        targetSha256,
        removedIds,
        upserts,
    };
}

export function applyCardDataDiff(baseEntries, diff) {
    const replacedOrRemovedIds = new Set(diff.removedIds || []);
    for (const item of diff.upserts || []) {
        replacedOrRemovedIds.add(Number(item.id));
    }

    const merged = [];
    for (const entry of baseEntries) {
        if (!replacedOrRemovedIds.has(Number(entry.id))) {
            merged.push({
                id: Number(entry.id),
                name: String(entry.name),
                phash: String(entry.phash),
                card_type: String(entry.card_type),
            });
        }
    }
    for (const item of diff.upserts || []) {
        merged.push({
            id: Number(item.id),
            name: String(item.name),
            phash: String(item.phash),
            card_type: String(item.card_type),
        });
    }
    merged.sort((a, b) => a.id - b.id);
    return merged;
}

function main() {
    const metaPath = path.join(__dirname, 'card-data-base.meta.json');
    const baseGzPath = path.join(__dirname, 'card-data-base.json.gz');
    const targetPath = path.join(rootDir, 'public', 'card_data.json');
    const diffOutPath = path.join(rootDir, 'public', 'card_data_diff.json');
    const manifestOutPath = path.join(rootDir, 'app', 'data', 'cardDataManifest.json');

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const baseJson = zlib.gunzipSync(fs.readFileSync(baseGzPath)).toString('utf8');
    const actualBaseSha = crypto.createHash('sha256').update(baseJson, 'utf8').digest('hex');
    if (actualBaseSha !== meta.baseSha256) {
        throw new Error(`card-data-base.json.gz SHA-256 mismatch: expected ${meta.baseSha256}, got ${actualBaseSha}`);
    }

    const baseEntries = JSON.parse(baseJson);
    const rawTargetText = fs.readFileSync(targetPath, 'utf8');
    const rawTargetEntries = JSON.parse(rawTargetText);
    const targetEntries = canonicalizeEntries(rawTargetEntries);
    const canonicalTargetJson = JSON.stringify(targetEntries);
    if (rawTargetText !== canonicalTargetJson) {
        fs.writeFileSync(targetPath, canonicalTargetJson, 'utf8');
    }

    const diff = computeCardDataDiff(baseEntries, targetEntries, meta);
    const reconstructed = applyCardDataDiff(baseEntries, diff);
    const reconstructedJson = JSON.stringify(reconstructed);
    const reconstructedSha = crypto.createHash('sha256').update(reconstructedJson, 'utf8').digest('hex');

    if (reconstructedSha !== diff.targetSha256) {
        throw new Error(`Card data diff verification failed: expected ${diff.targetSha256}, got ${reconstructedSha}`);
    }

    const diffJson = JSON.stringify(diff);
    const diffBytes = Buffer.byteLength(diffJson, 'utf8');
    const useFull = diffBytes > DIFF_SIZE_FALLBACK_THRESHOLD;

    fs.mkdirSync(path.dirname(diffOutPath), { recursive: true });
    fs.writeFileSync(diffOutPath, diffJson, 'utf8');

    const manifest = {
        targetHash: diff.targetHash,
        targetSha256: diff.targetSha256,
        baseVersion: meta.baseVersion,
        baseUrl: meta.baseUrl,
        baseSha256: meta.baseSha256,
        diffBytes,
        removedCount: diff.removedIds.length,
        upsertCount: diff.upserts.length,
        useFull,
    };

    fs.mkdirSync(path.dirname(manifestOutPath), { recursive: true });
    fs.writeFileSync(manifestOutPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    console.log(
        `[card-data-diff] target=${diff.targetHash} cards=${targetEntries.length} upserts=${diff.upserts.length} removed=${diff.removedIds.length} diffBytes=${diffBytes} useFull=${useFull}`,
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}

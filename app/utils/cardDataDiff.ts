export interface CardHashRecord {
    id: number;
    name: string;
    phash: string;
    card_type: string;
}

export interface CardDataDiffPayload {
    schema: number;
    baseVersion: string;
    baseSha256: string;
    targetHash: string;
    targetSha256: string;
    removedIds: number[];
    upserts: CardHashRecord[];
}

export interface CardDataManifest {
    targetHash: string;
    targetSha256: string;
    baseVersion: string;
    baseUrl: string;
    baseSha256: string;
    diffBytes: number;
    removedCount: number;
    upsertCount: number;
    useFull: boolean;
}

export function isValidCardDataDiff(value: unknown): value is CardDataDiffPayload {
    if (!value || typeof value !== 'object') return false;
    const item = value as CardDataDiffPayload;
    return item.schema === 1
        && typeof item.baseSha256 === 'string' && /^[a-f0-9]{64}$/.test(item.baseSha256)
        && typeof item.targetSha256 === 'string' && /^[a-f0-9]{64}$/.test(item.targetSha256)
        && Array.isArray(item.removedIds)
        && Array.isArray(item.upserts);
}

export function applyCardDataDiff(baseEntries: CardHashRecord[], diff: CardDataDiffPayload): CardHashRecord[] {
    const replacedOrRemovedIds = new Set<number>();
    for (const id of diff.removedIds) {
        replacedOrRemovedIds.add(Number(id));
    }
    for (const item of diff.upserts) {
        replacedOrRemovedIds.add(Number(item.id));
    }

    const merged: CardHashRecord[] = [];
    for (const entry of baseEntries) {
        const id = Number(entry.id);
        if (!replacedOrRemovedIds.has(id)) {
            merged.push({
                id,
                name: String(entry.name),
                phash: String(entry.phash),
                card_type: String(entry.card_type),
            });
        }
    }
    for (const item of diff.upserts) {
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

export async function sha256HexText(text: string): Promise<string | null> {
    if (typeof crypto === 'undefined' || !crypto?.subtle?.digest) return null;
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function extractJsonTextFromTarGz(tgzBytes: Uint8Array | ArrayBuffer): Promise<string> {
    if (typeof DecompressionStream !== 'function') {
        throw new Error('DecompressionStream unavailable');
    }
    const rawView = tgzBytes instanceof Uint8Array ? tgzBytes : new Uint8Array(tgzBytes);
    const copied = new Uint8Array(rawView.byteLength);
    copied.set(rawView);
    const tarBuf = await new Response(
        new Blob([copied]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer();
    const tar = new Uint8Array(tarBuf);
    const decoder = new TextDecoder();
    let offset = 0;

    while (offset + 512 <= tar.byteLength) {
        const header = tar.subarray(offset, offset + 512);
        const rawName = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '');
        if (!rawName) break;
        const prefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/, '');
        const fullName = (prefix ? `${prefix}/${rawName}` : rawName).toLowerCase();
        const sizeStr = decoder.decode(header.subarray(124, 136)).replace(/[\0\s]+$/g, '').trim();
        const size = sizeStr ? parseInt(sizeStr, 8) : 0;
        const typeFlag = header[156];
        const dataStart = offset + 512;

        if (!Number.isFinite(size) || size < 0 || dataStart + size > tar.byteLength) {
            throw new Error('Corrupt card data tar archive');
        }
        if ((typeFlag === 0 || typeFlag === 48) && fullName.endsWith('card_data.json')) {
            return decoder.decode(tar.subarray(dataStart, dataStart + size));
        }
        offset = dataStart + Math.ceil(size / 512) * 512;
    }

    throw new Error('No card_data.json entry found in archive');
}

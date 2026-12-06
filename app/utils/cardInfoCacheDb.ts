import { CardInfo } from '../types';

export interface PersistedCardRecord {
    cid: string;
    name: string;
    password: number;
    extraPasswords?: string[];
    cardInfo: CardInfo;
}

export interface CardInfoPersistenceAdapter {
    loadAll(versionHash: string): Promise<PersistedCardRecord[]>;
    saveMany(versionHash: string, records: PersistedCardRecord[]): Promise<void>;
}

const DB_NAME = 'getdeck-card-info-db';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_CARDS = 'cards';
const META_VERSION_KEY = 'card_data_hash';
const CACHE_SCHEMA_REV = 'v2';
const MAX_PERSISTED_CARDS = 5000;

function toStampedHash(versionHash: string): string {
    return `${versionHash}:${CACHE_SCHEMA_REV}`;
}

function openCardInfoDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
        return Promise.resolve(null);
    }
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_META)) {
                    db.createObjectStore(STORE_META, { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains(STORE_CARDS)) {
                    db.createObjectStore(STORE_CARDS, { keyPath: 'cid' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

const indexedDbAdapter: CardInfoPersistenceAdapter = {
    async loadAll(versionHash: string): Promise<PersistedCardRecord[]> {
        const db = await openCardInfoDb();
        if (!db) return [];

        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_META, STORE_CARDS], 'readwrite');
                const metaStore = tx.objectStore(STORE_META);
                const cardsStore = tx.objectStore(STORE_CARDS);

                let records: PersistedCardRecord[] = [];
                const metaReq = metaStore.get(META_VERSION_KEY);

                const stampedHash = toStampedHash(versionHash);
                metaReq.onsuccess = () => {
                    const savedHash = metaReq.result?.hash;
                    if (savedHash !== stampedHash) {
                        // card_data version changed: atomically wipe stale card details and stamp new version hash.
                        cardsStore.clear();
                        metaStore.put({ key: META_VERSION_KEY, hash: stampedHash });
                        records = [];
                        return;
                    }
                    const allReq = cardsStore.getAll();
                    allReq.onsuccess = () => {
                        if (Array.isArray(allReq.result)) {
                            records = allReq.result as PersistedCardRecord[];
                        }
                    };
                };

                tx.oncomplete = () => {
                    db.close();
                    resolve(records);
                };
                tx.onerror = () => {
                    db.close();
                    resolve([]);
                };
                tx.onabort = () => {
                    db.close();
                    resolve([]);
                };
            } catch {
                db.close();
                resolve([]);
            }
        });
    },

    async saveMany(versionHash: string, records: PersistedCardRecord[]): Promise<void> {
        const valid = records.filter(
            (r) => r.cid && Number(r.cid) > 0 && r.cardInfo && Number(r.cardInfo.password) > 0,
        );
        if (valid.length === 0) return;

        const db = await openCardInfoDb();
        if (!db) return;

        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_META, STORE_CARDS], 'readwrite');
                const metaStore = tx.objectStore(STORE_META);
                const cardsStore = tx.objectStore(STORE_CARDS);

                const stampedHash = toStampedHash(versionHash);
                const metaReq = metaStore.get(META_VERSION_KEY);
                metaReq.onsuccess = () => {
                    if (metaReq.result?.hash !== stampedHash) {
                        cardsStore.clear();
                        metaStore.put({ key: META_VERSION_KEY, hash: stampedHash });
                    }
                    const countReq = cardsStore.count();
                    countReq.onsuccess = () => {
                        if ((countReq.result || 0) + valid.length > MAX_PERSISTED_CARDS) {
                            cardsStore.clear();
                        }
                        for (const item of valid) {
                            cardsStore.put(item);
                        }
                    };
                };

                tx.oncomplete = () => {
                    db.close();
                    resolve();
                };
                tx.onerror = () => {
                    db.close();
                    resolve();
                };
                tx.onabort = () => {
                    db.close();
                    resolve();
                };
            } catch {
                db.close();
                resolve();
            }
        });
    },
};

let activeAdapter: CardInfoPersistenceAdapter = indexedDbAdapter;

export function setCardInfoPersistenceAdapterForTests(adapter: CardInfoPersistenceAdapter | null): void {
    activeAdapter = adapter ?? indexedDbAdapter;
}

export function getCardInfoPersistenceAdapter(): CardInfoPersistenceAdapter {
    return activeAdapter;
}

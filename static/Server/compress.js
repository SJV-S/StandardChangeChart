
import { encrypt, decrypt } from './crypto.js';

async function gzipCompress(data) {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(data);
    writer.close();
    return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

async function gzipDecompress(data, limit, onBytes) {
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(data).catch(() => {});
    writer.close().catch(() => {});
    const parts = [];
    let size = 0;
    for (const reader = ds.readable.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        onBytes?.(value.length);
        if (size > limit) {
            await reader.cancel();
            throw new Error('unpacks to too much');
        }
        parts.push(value);
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/**
 * @param {CryptoKey} key
 * @param {object|string} data
 * @param {string|null} [aad]
 * @returns {Promise<string>}
 */
export async function encryptCompressed(key, data, aad = null) {
    const json = typeof data === 'string' ? data : JSON.stringify(data);
    const compressed = await gzipCompress(new TextEncoder().encode(json));
    return encrypt(key, compressed, aad);
}

/**
 * @param {CryptoKey} key
 * @param {string} encryptedB64
 * @param {string|null} [aad]
 * @param {number} [limit] the most bytes it may unpack to
 * @param {(count: number) => void} [onBytes] told what it unpacks to, as it goes
 * @returns {Promise<object>}
 */
export async function decryptCompressed(key, encryptedB64, aad = null, limit = Infinity, onBytes) {
    const raw = await decrypt(key, encryptedB64, 'raw', aad);
    const bytes = (raw[0] === 0x1F && raw[1] === 0x8B)
        ? await gzipDecompress(raw, limit, onBytes)
        : raw;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
}

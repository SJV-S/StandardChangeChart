const GRID = 16;
const MAX_GEN = 150;
const TILE = 5;
const TILE_OFFSET = 5;
const CELLS = TILE * 2;
const CELL_PX = 4;
const HUE_STEPS = 16;
const MIDDLE_HUE_SHIFTS = [2, 5, 8, 11];
const LAST_HUE_SHIFTS = [4, 7, 10, 13];

async function sha256(data) {
    const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    return new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
}

class BitReader {
    constructor(bytes) { this.bytes = bytes; this.pos = 0; }
    next() {
        const bit = (this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1;
        this.pos++;
        return bit;
    }
    nextUint(bitCount) {
        let v = 0;
        for (let i = 0; i < bitCount; i++) v = v * 2 + this.next();
        return v;
    }
    nextFrac() { return this.nextUint(8) / 255; }
}

function seedGrid(digest) {
    const g = new Uint8Array(GRID * GRID);
    for (let i = 0; i < GRID * GRID; i++)
        g[i] = (digest[i >> 3] >> (7 - (i & 7))) & 1;
    return g;
}

function stepLife(g) {
    const n = new Uint8Array(GRID * GRID);
    for (let y = 0; y < GRID; y++)
        for (let x = 0; x < GRID; x++) {
            let nb = 0;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++)
                    if (dx | dy)
                        nb += g[((y+dy+GRID)%GRID)*GRID + (x+dx+GRID)%GRID];
            const a = g[y*GRID+x];
            n[y*GRID+x] = a ? (nb===2||nb===3?1:0) : (nb===3?1:0);
        }
    return n;
}

function lastAliveGenerations(grid) {
    const lastAlive = new Uint8Array(GRID * GRID);
    const seen = new Set();
    for (let generation = 1; generation <= MAX_GEN; generation++) {
        const key = grid.toString();
        if (seen.has(key)) break;
        seen.add(key);
        for (let i = 0; i < grid.length; i++) if (grid[i]) lastAlive[i] = generation;
        grid = stepLife(grid);
    }
    return lastAlive;
}

function rankTile(lastAlive) {
    const cells = [];
    for (let y = 0; y < TILE; y++)
        for (let x = 0; x < TILE; x++)
            cells.push(lastAlive[(y + TILE_OFFSET) * GRID + x + TILE_OFFSET]);
    const order = cells.map((_, i) => i).sort((a, b) => cells[a] - cells[b] || a - b);
    const ranks = [];
    order.forEach((cell, rank) => { ranks[cell] = rank; });
    return ranks;
}

function oklchToRgb(lightness, chroma, hue) {
    const gamma = v => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    for (; ; chroma *= 0.95) {
        const a = chroma * Math.cos(hue), b = chroma * Math.sin(hue);
        const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
        const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
        const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
        const rgb = [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ];
        if (chroma < 0.001 || rgb.every(v => v >= -0.001 && v <= 1.001))
            return rgb.map(v => Math.round(gamma(Math.min(1, Math.max(0, v))) * 255));
    }
}

function pickInks(bits) {
    const hue = bits.nextUint(4);
    const middleHue = hue + MIDDLE_HUE_SHIFTS[bits.nextUint(2)];
    const lastHue = hue + LAST_HUE_SHIFTS[bits.nextUint(2)];
    const ink = (lightness, chroma, step) => oklchToRgb(lightness, chroma, step / HUE_STEPS * 2 * Math.PI);
    return bits.next()
        ? [ink(0.30, 0.11, hue), ink(0.62, 0.20, middleHue), ink(0.90, 0.14, lastHue)]
        : [ink(0.93, 0.07, hue), ink(0.68, 0.19, middleHue), ink(0.36, 0.14, lastHue)];
}

function symmetricCells(x, y, mirrored) {
    const N = CELLS - 1;
    return mirrored
        ? [[x, y], [N - x, y], [x, N - y], [N - x, N - y]]
        : [[x, y], [N - y, x], [y, N - x], [N - x, N - y]];
}

/** @param {HTMLCanvasElement} canvas @param {string} key @returns {Promise<void>} */
export async function drawLifeHash(canvas, key) {
    const digest = await sha256(key);
    const bits = new BitReader(await sha256(digest));
    const ranks = rankTile(lastAliveGenerations(seedGrid(digest)));
    const middleStart = Math.floor(ranks.length * (0.36 + 0.12 * bits.nextFrac()));
    const lastStart = Math.floor(ranks.length * (0.70 + 0.12 * bits.nextFrac()));
    const inks = pickInks(bits);
    const mirrored = bits.next();

    canvas.width = canvas.height = CELLS * CELL_PX;
    const ctx = canvas.getContext('2d');
    ranks.forEach((rank, i) => {
        ctx.fillStyle = `rgb(${inks[rank < middleStart ? 0 : rank < lastStart ? 1 : 2].join(',')})`;
        for (const [x, y] of symmetricCells(i % TILE, Math.floor(i / TILE), mirrored))
            ctx.fillRect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX);
    });
}

/** @type {Map<string, Promise<string>>} */
const pictures = new Map();

/** @param {string} key @returns {Promise<string>} the LifeHash as an address for an image, drawn once */
export function lifeHashPicture(key) {
    if (!pictures.has(key)) {
        const canvas = document.createElement('canvas');
        pictures.set(key, drawLifeHash(canvas, key).then(() => canvas.toDataURL()));
    }
    return pictures.get(key);
}

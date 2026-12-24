const MAX_SCALE = 3;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_ZOOM = 2.5;
const TAP_MOVES_PX = 10;
const TAPS_APART_PX = 40;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** @param {{x: number, y: number}[]} points one or two @returns {{x: number, y: number, spread: number}} */
function gripOf([a, b = a]) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}

/**
 * A picture that fills `box`, moved with one finger and zoomed with two or a double tap.
 * @param {HTMLElement} box
 * @param {HTMLImageElement} img
 * @returns {{show: (url: string) => Promise<void>}} `show` keeps the place when it replaces a picture
 */
export function startPictureZoom(box, img) {
    const at = { x: 0, y: 0, scale: 0 };
    let sharpScale = 0;
    let isFitted = true;
    /** @type {Map<number, {x: number, y: number}>} */
    const fingers = new Map();
    let travelled = 0;
    let lastTap = null;

    const fitScale = () => Math.min(box.clientWidth / img.naturalWidth, box.clientHeight / img.naturalHeight);
    const isReady = () => img.naturalWidth > 0 && box.clientWidth > 0 && box.clientHeight > 0;

    function place() {
        const inside = (offset, size, room) => (size <= room ? (room - size) / 2 : clamp(offset, room - size, 0));
        at.x = inside(at.x, img.naturalWidth * at.scale, box.clientWidth);
        at.y = inside(at.y, img.naturalHeight * at.scale, box.clientHeight);
        img.style.transform = `translate(${at.x}px, ${at.y}px) scale(${at.scale / sharpScale})`;
    }

    /** A scaled image is blurry until it gets its size as a width. */
    function sharpen() {
        sharpScale = at.scale;
        img.style.width = `${img.naturalWidth * at.scale}px`;
        img.style.height = `${img.naturalHeight * at.scale}px`;
        place();
    }

    /** @param {number} scale @param {{x: number, y: number}} point that stays where it is */
    function zoomTo(scale, { x, y }) {
        const fit = fitScale();
        const next = clamp(scale, fit, Math.max(fit, MAX_SCALE));
        at.x = x - (x - at.x) * next / at.scale;
        at.y = y - (y - at.y) * next / at.scale;
        at.scale = next;
        isFitted = next === fit;
    }

    function fitAgain() {
        if (!isReady()) return;
        if (isFitted || !at.scale) at.scale = fitScale();
        else zoomTo(at.scale, { x: box.clientWidth / 2, y: box.clientHeight / 2 });
        sharpen();
    }

    function pointOf({ clientX, clientY }) {
        const { left, top } = box.getBoundingClientRect();
        return { x: clientX - left, y: clientY - top };
    }

    function tapped(point) {
        const now = performance.now();
        const isSecond = lastTap && now - lastTap.time < DOUBLE_TAP_MS && Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < TAPS_APART_PX;
        lastTap = isSecond ? null : { ...point, time: now };
        if (isSecond) zoomTo(isFitted ? fitScale() * DOUBLE_TAP_ZOOM : 0, point);
    }

    box.addEventListener('pointerdown', (event) => {
        if (!isReady() || fingers.size === 2) return;
        box.setPointerCapture(event.pointerId);
        if (!fingers.size) travelled = 0;
        else travelled = Infinity;
        fingers.set(event.pointerId, pointOf(event));
    });
    box.addEventListener('pointermove', (event) => {
        if (!fingers.has(event.pointerId)) return;
        const before = gripOf([...fingers.values()]);
        fingers.set(event.pointerId, pointOf(event));
        const after = gripOf([...fingers.values()]);
        travelled += Math.hypot(after.x - before.x, after.y - before.y);
        at.x += after.x - before.x;
        at.y += after.y - before.y;
        if (fingers.size === 2) zoomTo(at.scale * after.spread / before.spread, after);
        place();
    });
    const lifted = (event) => {
        if (!fingers.delete(event.pointerId) || fingers.size) return;
        if (event.type === 'pointerup' && travelled < TAP_MOVES_PX) tapped(pointOf(event));
        sharpen();
    };
    for (const type of ['pointerup', 'pointercancel']) box.addEventListener(type, lifted);
    new ResizeObserver(fitAgain).observe(box);

    return {
        async show(url) {
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error('The picture could not be shown'));
                img.src = url;
            });
            fitAgain();
            img.classList.remove('invisible');
        },
    };
}

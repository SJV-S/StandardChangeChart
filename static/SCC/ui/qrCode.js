/**
 * @param {string} text
 * @returns {string} a picture that fills what it is put in
 */
export function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const size = qr.getModuleCount();
    let squares = '';
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) if (qr.isDark(y, x)) squares += `M${x} ${y}h1v1h-1z`;
    }
    return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" class="block w-full h-full text-gray-900" aria-hidden="true"><path fill="currentColor" d="${squares}"/></svg>`;
}

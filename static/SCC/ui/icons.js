import { COLORS } from '../config.js';
// Helper to generate size attributes
const sizeAttrs = (size) => size
    ? `width="${size}" height="${size}"`
    : 'width="2rem" height="2rem"';

export const icons = {
    phaseTextTop: (size = null, showText = true) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <line x1="20" y1="20" x2="20" y2="80" stroke="black" stroke-width="3" stroke-linecap="square"/>
            <line x1="20" y1="20" x2="50" y2="20" stroke="black" stroke-width="3" stroke-linecap="square"/>
            ${showText ? '<text x="55" y="23" font-family="Arial, sans-serif" font-size="14" fill="black">TEXT</text>' : ''}
        </svg>
    `,

    phaseTextBottom: (size = null, showText = true) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <line x1="20" y1="20" x2="20" y2="80" stroke="black" stroke-width="3" stroke-linecap="square"/>
            <line x1="20" y1="80" x2="50" y2="80" stroke="black" stroke-width="3" stroke-linecap="square"/>
            ${showText ? '<text x="55" y="83" font-family="Arial, sans-serif" font-size="14" fill="black">TEXT</text>' : ''}
        </svg>
    `,

    aimDiagonal: (size = null, showText = true) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <line x1="20" y1="80" x2="80" y2="20" stroke="black" stroke-width="3" stroke-linecap="square"/>
            ${showText ? '<text x="50" y="44" font-family="Arial, sans-serif" font-size="14" fill="black" text-anchor="middle" transform="rotate(-45 50 44)">TEXT</text>' : ''}
        </svg>
    `,

    aimHorizontal: (size = null, showText = true) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <line x1="20" y1="50" x2="80" y2="50" stroke="black" stroke-width="3" stroke-linecap="square"/>
            ${showText ? '<text x="50" y="45" font-family="Arial, sans-serif" font-size="14" fill="black" text-anchor="middle">TEXT</text>' : ''}
        </svg>
    `,

    aimRange: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <rect x="12" y="42" width="76" height="28" fill="${COLORS.RANGE}" fill-opacity="0.35"/>
            <text x="50" y="36" font-family="Arial, sans-serif" font-size="14" fill="black" text-anchor="middle">TEXT</text>
        </svg>
    `,

    phaseRange: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" ${sizeAttrs(size)}>
            <rect x="36" y="28" width="28" height="60" fill="${COLORS.RANGE}" fill-opacity="0.35"/>
            <text x="50" y="22" font-family="Arial, sans-serif" font-size="14" fill="black" text-anchor="middle">TEXT</text>
        </svg>
    `,

    otherCeleration: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M4 12h16M4 12l15-6M4 12l15 6M4 12l11-9M4 12l11 9"/>
        </svg>
    `,

    otherFlag: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" ${sizeAttrs(size)}>
            <path d="M160 96C160 78.3 145.7 64 128 64C110.3 64 96 78.3 96 96L96 544C96 561.7 110.3 576 128 576C145.7 576 160 561.7 160 544L160 422.4L222.7 403.6C264.6 391 309.8 394.9 348.9 414.5C391.6 435.9 441.4 438.5 486.1 421.7L523.2 407.8C535.7 403.1 544 391.2 544 377.8L544 130.1C544 107.1 519.8 92.1 499.2 102.4L487.4 108.3C442.5 130.8 389.6 130.8 344.6 108.3C308.2 90.1 266.3 86.5 227.4 98.2L160 118.4L160 96z"/>
        </svg>
    `,

    otherCrosshairs: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" ${sizeAttrs(size)}>
            <path d="M320 48C337.7 48 352 62.3 352 80L352 98.3C450.1 112.3 527.7 189.9 541.7 288L560 288C577.7 288 592 302.3 592 320C592 337.7 577.7 352 560 352L541.7 352C527.7 450.1 450.1 527.7 352 541.7L352 560C352 577.7 337.7 592 320 592C302.3 592 288 577.7 288 560L288 541.7C189.9 527.7 112.3 450.1 98.3 352L80 352C62.3 352 48 337.7 48 320C48 302.3 62.3 288 80 288L98.3 288C112.3 189.9 189.9 112.3 288 98.3L288 80C288 62.3 302.3 48 320 48zM163.2 352C175.9 414.7 225.3 464.1 288 476.8L288 464C288 446.3 302.3 432 320 432C337.7 432 352 446.3 352 464L352 476.8C414.7 464.1 464.1 414.7 476.8 352L464 352C446.3 352 432 337.7 432 320C432 302.3 446.3 288 464 288L476.8 288C464.1 225.3 414.7 175.9 352 163.2L352 176C352 193.7 337.7 208 320 208C302.3 208 288 193.7 288 176L288 163.2C225.3 175.9 175.9 225.3 163.2 288L176 288C193.7 288 208 302.3 208 320C208 337.7 193.7 352 176 352L163.2 352zM320 272C346.5 272 368 293.5 368 320C368 346.5 346.5 368 320 368C293.5 368 272 346.5 272 320C272 293.5 293.5 272 320 272z"/>
        </svg>
    `,

    otherEye: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
    `,

    otherEyeSlash: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/>
        </svg>
    `,

    otherPen: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" ${sizeAttrs(size)}>
            <path d="M416.9 85.2L372 130.1L509.9 268L554.8 223.1C568.4 209.6 576 191.2 576 172C576 152.8 568.4 134.4 554.8 120.9L519.1 85.2C505.6 71.6 487.2 64 468 64C448.8 64 430.4 71.6 416.9 85.2zM338.1 164L122.9 379.1C112.2 389.8 104.4 403.2 100.3 417.8L64.9 545.6C62.6 553.9 64.9 562.9 71.1 569C77.3 575.1 86.2 577.5 94.5 575.2L222.3 539.7C236.9 535.6 250.2 527.9 261 517.1L476 301.9L338.1 164z"/>
        </svg>
    `,

    otherTrash: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/>
        </svg>
    `,

    otherGear: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 010 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 010-.255c.007-.378-.138-.75-.43-.99l-1.004-.828a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.281z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
    `,

    otherNote: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${sizeAttrs(size)} fill="none" stroke="currentColor" stroke-width="1.5">
            <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
        </svg>
    `,

    pencil: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125"/>
        </svg>
    `,

    zoom: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"/>
        </svg>
    `,

    arrowLeft: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18"/>
        </svg>
    `,

    otherCamera: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M6.827 6.175A2.31 2.31 0 015.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 00-1.134-.175 2.31 2.31 0 01-1.64-1.055l-.822-1.316a2.192 2.192 0 00-1.736-1.039 48.774 48.774 0 00-5.232 0 2.192 2.192 0 00-1.736 1.039l-.821 1.316z"/><path d="M16.5 12.75a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0z"/>
        </svg>
    `,

    csvExportSvgIcon: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <rect x="3" y="4.5" width="18" height="15" rx="1.5"/>
            <path d="M3 9.5h18M3 14.5h18M9 9.5v10"/>
        </svg>
    `,

    // Legend marker icons - all standardized to 20x20 container
    markerCircle: (size = 20, fillColor = 'black', strokeColor = 'black') => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">
            <circle cx="10" cy="10" r="${Math.min(size/2, 9)}" fill="${fillColor}" stroke="${strokeColor}" stroke-width="1"/>
        </svg>
    `,

    markerSquare: (size = 20, fillColor = 'black', strokeColor = 'black') => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">
            <rect x="${10 - Math.min(size/2, 9)}" y="${10 - Math.min(size/2, 9)}" width="${Math.min(size, 18)}" height="${Math.min(size, 18)}" fill="${fillColor}" stroke="${strokeColor}" stroke-width="1"/>
        </svg>
    `,

    markerTriangle: (size = 20, fillColor = 'black', strokeColor = 'black') => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">
            <polygon points="10,${10 - Math.min(size/2, 9)} ${10 + Math.min(size/2, 9)},${10 + Math.min(size/2, 9)} ${10 - Math.min(size/2, 9)},${10 + Math.min(size/2, 9)}" fill="${fillColor}" stroke="${strokeColor}" stroke-width="1"/>
        </svg>
    `,

    markerDiamond: (size = 20, fillColor = 'black', strokeColor = 'black') => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">
            <polygon points="10,${10 - Math.min(size/2, 9)} ${10 + Math.min(size/2, 9)},10 10,${10 + Math.min(size/2, 9)} ${10 - Math.min(size/2, 9)},10" fill="${fillColor}" stroke="${strokeColor}" stroke-width="1"/>
        </svg>
    `,

    directionArrow: (size = null, degrees = 0) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${sizeAttrs(size)} fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <g transform="rotate(${degrees} 12 12)">
                <line x1="12" y1="20" x2="12" y2="4"/>
                <polyline points="8,8 12,4 16,8"/>
            </g>
        </svg>
    `,

    halfArrow: (width = '1.5rem', height = '0.75rem', degrees = 0) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12" width="${width}" height="${height}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <g transform="rotate(${degrees} 12 6)">
                <line x1="12" y1="12" x2="12" y2="2"/>
                <polyline points="8,6 12,2 16,6"/>
            </g>
        </svg>
    `,

    // Chevron for expandable sections
    chevronDown: (size = 16) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="${size}" height="${size}">
            <path d="M5 7L10 12L15 7" stroke="black" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
    `,

    // Legend panel icon — bordered box with two series entries (dot + line)
    legend: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${sizeAttrs(size)} fill="none" stroke="currentColor" stroke-linecap="round">
            <rect x="2" y="4" width="20" height="16" rx="1.5" stroke-width="1.5"/>
            <circle cx="6.5" cy="10" r="1.5" fill="currentColor" stroke="none"/>
            <line x1="9.5" y1="10" x2="19" y2="10" stroke-width="1.5"/>
            <circle cx="6.5" cy="15" r="1.5" fill="currentColor" stroke="none"/>
            <line x1="9.5" y1="15" x2="19" y2="15" stroke-width="1.5"/>
        </svg>
    `,

    // Grid icon for legend
    grid: (size = 20) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
            <line x1="8" y1="3" x2="8" y2="21"/>
            <line x1="16" y1="3" x2="16" y2="21"/>
            <line x1="3" y1="8" x2="21" y2="8"/>
            <line x1="3" y1="16" x2="21" y2="16"/>
        </svg>
    `,

    // Scatter line icon (regression line with data points) — same geometry as trendLine
    scatterLine: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ${sizeAttrs(size)}>
            <line x1="20" y1="165" x2="180" y2="35" stroke="black" stroke-width="8"/>
            <circle cx="40" cy="175" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="65" cy="100" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="95" cy="130" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="120" cy="55" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="145" cy="90" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="175" cy="15" r="8" fill="none" stroke="black" stroke-width="4"/>
        </svg>
    `,

    trendRateLabel: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ${sizeAttrs(size)}>
            <line x1="20" y1="180" x2="180" y2="60" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linecap="round"/>
            <text x="78" y="88" font-family="Open Sans, sans-serif" font-size="72" font-weight="600" fill="currentColor" text-anchor="middle">×2</text>
        </svg>
    `,

    // Trend line with bounce envelope (dashed parallel lines offset perpendicular to trend)
    trendWithBounce: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ${sizeAttrs(size)}>
            <line x1="20" y1="165" x2="180" y2="35" stroke="black" stroke-width="4" stroke-dasharray="8,6" transform="translate(-22.07, -27.16)"/>
            <line x1="20" y1="165" x2="180" y2="35" stroke="black" stroke-width="4" stroke-dasharray="8,6" transform="translate(22.07, 27.16)"/>
            <line x1="20" y1="165" x2="180" y2="35" stroke="black" stroke-width="8"/>
            <circle cx="40" cy="175" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="65" cy="100" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="95" cy="130" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="120" cy="55" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="145" cy="90" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="175" cy="15" r="8" fill="none" stroke="black" stroke-width="4"/>
        </svg>
    `,

    // Level line (horizontal) without envelope
    levelWithoutBounce: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ${sizeAttrs(size)}>
            <line x1="20" y1="100" x2="180" y2="100" stroke="black" stroke-width="8"/>
            <circle cx="35" cy="75" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="65" cy="125" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="90" cy="70" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="115" cy="130" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="145" cy="80" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="170" cy="118" r="8" fill="none" stroke="black" stroke-width="4"/>
        </svg>
    `,

    // Level line (horizontal) with bounce envelope (dashed parallels above and below)
    levelWithBounce: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" ${sizeAttrs(size)}>
            <line x1="20" y1="65" x2="180" y2="65" stroke="black" stroke-width="4" stroke-dasharray="8,6"/>
            <line x1="20" y1="135" x2="180" y2="135" stroke="black" stroke-width="4" stroke-dasharray="8,6"/>
            <line x1="20" y1="100" x2="180" y2="100" stroke="black" stroke-width="8"/>
            <circle cx="35" cy="80" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="65" cy="120" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="90" cy="75" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="115" cy="125" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="145" cy="85" r="8" fill="none" stroke="black" stroke-width="4"/>
            <circle cx="170" cy="115" r="8" fill="none" stroke="black" stroke-width="4"/>
        </svg>
    `,

    shareLink: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244"/>
        </svg>
    `,

    lockSolid: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" ${sizeAttrs(size)}>
            <path d="M256 160L256 224L384 224L384 160C384 124.7 355.3 96 320 96C284.7 96 256 124.7 256 160zM192 224L192 160C192 89.3 249.3 32 320 32C390.7 32 448 89.3 448 160L448 224C483.3 224 512 252.7 512 288L512 512C512 547.3 483.3 576 448 576L192 576C156.7 576 128 547.3 128 512L128 288C128 252.7 156.7 224 192 224z"/>
        </svg>
    `,

    jsonExport: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/>
        </svg>
    `,

    crosshair: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M12 3v5m0 8v5M3 12h5m8 0h5"/>
            <circle cx="12" cy="12" r="1"/>
        </svg>
    `,

    magnifyingGlass: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="currentColor" ${sizeAttrs(size)}>
            <path d="M480 272C480 317.9 465.1 360.3 440 394.7L566.6 521.4C579.1 533.9 579.1 554.2 566.6 566.7C554.1 579.2 533.8 579.2 521.3 566.7L394.7 440C360.3 465.1 317.9 480 272 480C157.1 480 64 386.9 64 272C64 157.1 157.1 64 272 64C386.9 64 480 157.1 480 272zM272 416C351.5 416 416 351.5 416 272C416 192.5 351.5 128 272 128C192.5 128 128 192.5 128 272C128 351.5 192.5 416 272 416z"/>
        </svg>
    `,

    fullscreenExpand: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"/>
        </svg>
    `,

    fullscreenCompress: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25"/>
        </svg>
    `,

    viewOnly: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
        </svg>
    `,

    sharedEdit: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"/>
        </svg>
    `,

    helpCircle: (size = 18) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="${size}" height="${size}" fill="currentColor">
            <path fill-rule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-3a1 1 0 00-.867.5 1 1 0 11-1.731-1A3 3 0 0113 8a3.001 3.001 0 01-2 2.83V11a1 1 0 11-2 0v-1a1 1 0 011-1 1 1 0 100-2zm0 8a1 1 0 100-2 1 1 0 000 2z" clip-rule="evenodd"/>
        </svg>
    `,

    ownerSharing: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="currentColor" ${sizeAttrs(size)}>
            <path d="M448 256C501 256 544 213 544 160C544 107 501 64 448 64C395 64 352 107 352 160C352 165.4 352.5 170.8 353.3 176L223.6 248.1C206.7 233.1 184.4 224 160 224C107 224 64 267 64 320C64 373 107 416 160 416C184.4 416 206.6 406.9 223.6 391.9L353.3 464C352.4 469.2 352 474.5 352 480C352 533 395 576 448 576C501 576 544 533 544 480C544 427 501 384 448 384C423.6 384 401.4 393.1 384.4 408.1L254.7 336C255.6 330.8 256 325.5 256 320C256 314.5 255.5 309.2 254.7 304L384.4 231.9C401.3 246.9 423.6 256 448 256z"/>
        </svg>
    `,

    handRegular: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="currentColor" ${sizeAttrs(size)}>
            <path d="M320.5 64C295.2 64 273.3 78.7 262.9 100C255.9 97.4 248.4 96 240.5 96C205.2 96 176.5 124.7 176.5 160L176.5 325.5L173.8 322.8C148.8 297.8 108.3 297.8 83.3 322.8C58.3 347.8 58.3 388.3 83.3 413.3L171 501C219 549 284.1 576 352 576L368.5 576C370 576 371.5 575.9 373 575.6C464.7 569.4 538 496.2 544.1 404.5C544.4 403 544.5 401.5 544.5 400L544.5 224C544.5 188.7 515.8 160 480.5 160C475 160 469.6 160.7 464.5 162L464.5 160C464.5 124.7 435.8 96 400.5 96C392.6 96 385.1 97.4 378.1 100C367.7 78.7 345.8 64 320.5 64zM304.5 160.1L304.5 160L304.5 128C304.5 119.2 311.7 112 320.5 112C329.3 112 336.5 119.2 336.5 128L336.5 296C336.5 309.3 347.2 320 360.5 320C373.8 320 384.5 309.3 384.5 296L384.5 160C384.5 151.2 391.7 144 400.5 144C409.3 144 416.5 151.2 416.5 160L416.5 296C416.5 309.3 427.2 320 440.5 320C453.8 320 464.5 309.3 464.5 296L464.5 224C464.5 215.2 471.7 208 480.5 208C489.3 208 496.5 215.2 496.5 224L496.5 396.9C496.4 397.5 496.4 398.2 496.3 398.8C492.9 468.5 437 524.4 367.3 527.8C366.7 527.8 366 527.9 365.4 528L352 528C296.9 528 244 506.1 205 467.1L117.2 379.3C111 373.1 111 362.9 117.2 356.7C123.4 350.5 133.6 350.5 139.8 356.7L183.5 400.4C190.4 407.3 200.7 409.3 209.7 405.6C218.7 401.9 224.5 393.1 224.5 383.4L224.5 160C224.5 151.2 231.7 144 240.5 144C249.3 144 256.5 151.1 256.5 159.9L256.5 296C256.5 309.3 267.2 320 280.5 320C293.8 320 304.5 309.3 304.5 296L304.5 160.1z"/>
        </svg>
    `,

    undoArrow: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"/>
        </svg>
    `,

    redoArrow: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M15 15l6-6m0 0l-6-6m6 6H9a6 6 0 000 12h3"/>
        </svg>
    `,

    handSolid: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="currentColor" ${sizeAttrs(size)}>
            <path d="M352 96C352 78.3 337.7 64 320 64C302.3 64 288 78.3 288 96L288 304C288 312.8 280.8 320 272 320C263.2 320 256 312.8 256 304L256 128C256 110.3 241.7 96 224 96C206.3 96 192 110.3 192 128L192 400C192 401.5 192 403.1 192.1 404.6L131.6 347C115.6 331.8 90.3 332.4 75 348.4C59.7 364.4 60.4 389.7 76.4 405L188.8 512C231.9 553.1 289.2 576 348.8 576L368 576C465.2 576 544 497.2 544 400L544 192C544 174.3 529.7 160 512 160C494.3 160 480 174.3 480 192L480 304C480 312.8 472.8 320 464 320C455.2 320 448 312.8 448 304L448 128C448 110.3 433.7 96 416 96C398.3 96 384 110.3 384 128L384 304C384 312.8 376.8 320 368 320C359.2 320 352 312.8 352 304L352 96z"/>
        </svg>
    `,

    // Toolbar twin of the "Show as Data Distribution" toggle — rows of bars,
    // which is what a dot distribution reads as once the dots line up.
    chartBar: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M4 4v14a2 2 0 002 2h14M8 7h7M8 11h5M8 15h9"/>
        </svg>
    `,

    // Quarter-turn arrow — flips a silo label between horizontal and vertical.
    rotateLabel: (size = null) => `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${sizeAttrs(size)}>
            <path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>
        </svg>
    `
};

/**
 * @param {HTMLElement} container
 * @param {string|Function} svgSource
 * @param {Object} options
 */
export function applySvgCursor(container, svgSource, options = {}) {
    const {size = 32, hotspotX = 16, hotspotY = 16} = options;
    const svgString = typeof svgSource === 'function' ? svgSource(size) : svgSource;
    const encoded = encodeURIComponent(svgString.replace(/\s+/g, ' ').trim());
    const cursor = `url("data:image/svg+xml,${encoded}") ${hotspotX} ${hotspotY}, crosshair`;

    const svgLayer = container.querySelector('.engine-svg-container');
    if (svgLayer) svgLayer.style.cursor = cursor;
}

/** @param {HTMLElement} container */
export function restoreCursor(container) {
    const svgLayer = container.querySelector('.engine-svg-container');
    if (svgLayer) svgLayer.style.cursor = '';
}

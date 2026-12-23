import { COLOR_NONE } from '../config.js';

export const SWATCHES = [
    '#000000', '#424242', '#9e9e9e', '#e0e0e0', '#ffffff',
    '#f44336', '#ff9800', '#ffeb3b', '#4caf50', '#2196f3',
    '#e91e63', '#9c27b0', '#00bcd4', '#009688', '#ff5722',
    '#b71c1c', '#1a237e', '#1b5e20', '#4a148c', '#795548',
];

const SWATCH_NAMES = {
    '#000000': 'Black', '#424242': 'Dark grey', '#9e9e9e': 'Grey', '#e0e0e0': 'Light grey', '#ffffff': 'White',
    '#f44336': 'Red', '#ff9800': 'Orange', '#ffeb3b': 'Yellow', '#4caf50': 'Green', '#2196f3': 'Blue',
    '#e91e63': 'Pink', '#9c27b0': 'Purple', '#00bcd4': 'Cyan', '#009688': 'Teal', '#ff5722': 'Deep orange',
    '#b71c1c': 'Dark red', '#1a237e': 'Navy', '#1b5e20': 'Dark green', '#4a148c': 'Dark purple', '#795548': 'Brown',
    'black': 'Black', 'white': 'White', [COLOR_NONE]: 'None',
};

/** @param {string} value @returns {string} */
function swatchName(value) {
    return SWATCH_NAMES[value.toLowerCase()] ?? value.toUpperCase();
}

const COLS = 5;
let styleInjected = false;

function injectStyle() {
    if (styleInjected) return;
    styleInjected = true;
    const style = document.createElement('style');
    style.textContent = `
        .swatch-popup { display:none; position:fixed; z-index:10001; background:#fff; border:2px solid #d1d5db; border-radius:0.375rem; padding:0.375rem; box-shadow:0 4px 12px rgba(0,0,0,0.2); }
        .swatch-popup .swatch-grid { display:grid; grid-template-columns:repeat(${COLS},1.5rem); gap:0.25rem; }
        .swatch-popup button { width:1.5rem; height:1.5rem; border:2px solid #d1d5db; border-radius:0.25rem; cursor:pointer; padding:0; }
        .swatch-popup button:hover { outline:2px solid var(--color-brand); outline-offset:1px; }
        .swatch-popup button.swatch-selected { outline:2px solid #000; outline-offset:1px; }
        .swatch-popup .swatch-none-row { width:100%; height:1.5rem; margin-bottom:0.25rem; font-size:0.6875rem; font-weight:600; letter-spacing:0.03em; color:#6b7280; background-color:#fff; }
        /* Trigger button when None is set: say so in words, matching the popup's None cell. */
        .swatch-none-label { display:flex; align-items:center; justify-content:center; background-color:#fff; font-size:0.6875rem; font-weight:600; letter-spacing:0.03em; color:#6b7280; }
    `;
    document.head.appendChild(style);
}

// carrying a background fill.
function paintButton(button, value) {
    const isNone = value === COLOR_NONE;
    button.classList.toggle('swatch-none-label', isNone);
    button.textContent = isNone ? 'None' : '';
    button.style.backgroundColor = isNone ? '' : value;
}

function buildPopup(hiddenInput, button, { swatches, allowNone, cols, container }) {
    const popup = document.createElement('div');
    popup.className = 'swatch-popup';

    // Every cell — the None row included — commits through here, so selection
    // highlighting and change notification stay identical across both.
    const commit = (value) => {
        hiddenInput.value = value;
        paintButton(button, value);
        syncSelectedSwatch(popup, value);
        popup.style.display = 'none';
        hiddenInput.dispatchEvent(new Event('input', { bubbles: true }));
        hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    };

    if (allowNone) {
        const noneBtn = document.createElement('button');
        noneBtn.type = 'button';
        noneBtn.title = COLOR_NONE;
        noneBtn.textContent = 'None';
        noneBtn.className = 'swatch-none-row';
        noneBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            commit(COLOR_NONE);
        });
        popup.appendChild(noneBtn);
    }

    const grid = document.createElement('div');
    grid.className = 'swatch-grid';
    // The stylesheet's column count covers the default palette; a caller-supplied
    // palette sets its own so a short list doesn't leave empty grid tracks.
    grid.style.gridTemplateColumns = `repeat(${cols}, 1.5rem)`;

    for (const color of swatches) {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.title = color;
        swatch.style.backgroundColor = color;

        swatch.addEventListener('click', (e) => {
            e.stopPropagation();
            commit(color);
        });

        grid.appendChild(swatch);
    }

    popup.appendChild(grid);
    container.appendChild(popup);
    return popup;
}

function positionPopup(popup, button) {
    const rect = button.getBoundingClientRect();
    popup.style.display = 'block';
    const popupRect = popup.getBoundingClientRect();
    popup.style.display = 'none';

    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < popupRect.height + 8) {
        popup.style.top = 'auto';
        popup.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    } else {
        popup.style.bottom = 'auto';
        popup.style.top = `${rect.bottom + 4}px`;
    }
    popup.style.left = `${rect.left}px`;
}

function syncSelectedSwatch(popup, value) {
    popup.querySelectorAll('button').forEach(s => {
        s.classList.toggle('swatch-selected', s.title.toLowerCase() === value.toLowerCase());
    });
}

/**
 * @param {HTMLInputElement} input
 * @param {object} [options]
 * @param {string[]} [options.swatches]
 * @param {boolean} [options.allowNone]
 * @param {HTMLElement} [options.container]
 * @returns {HTMLInputElement}
 */
export function initSwatchPicker(input, options = {}) {
    injectStyle();

    const swatches = options.swatches || SWATCHES;
    const allowNone = options.allowNone !== false;
    const container = options.container || document.body;
    const cols = Math.min(swatches.length, COLS);

    const wrapper = document.createElement('div');
    wrapper.style.position = 'relative';
    const nameLabel = input.dataset.swatchName !== undefined ? document.createElement('span') : null;
    if (nameLabel) wrapper.className = 'swatch-with-name';

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'hidden';
    hiddenInput.id = input.id;
    hiddenInput.name = input.name || '';
    hiddenInput.value = input.value || '#000000';

    const button = document.createElement('button');
    button.type = 'button';
    // Preserve sizing/border classes from the original input; strip focus/padding utilities
    button.className = input.className
        .split(' ')
        .filter(c => !c.startsWith('focus:') && !c.startsWith('px-') && !c.startsWith('py-'))
        .join(' ') + ' p-0';
    paintButton(button, hiddenInput.value);

    const popup = buildPopup(hiddenInput, button, { swatches, allowNone, cols, container });

    // Override .value setter so programmatic assignment (e.g. loadConfigPanel) updates the button
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(hiddenInput, 'value', {
        get() { return native.get.call(this); },
        set(v) {
            native.set.call(this, v);
            paintButton(button, v);
            if (nameLabel) nameLabel.textContent = swatchName(v);
        },
    });
    if (nameLabel) nameLabel.textContent = swatchName(hiddenInput.value);

    button.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = popup.style.display !== 'none';
        document.querySelectorAll('.swatch-popup').forEach(p => { p.style.display = 'none'; });
        if (!isOpen) {
            syncSelectedSwatch(popup, hiddenInput.value);
            positionPopup(popup, button);
            popup.style.display = 'block';
        }
    });

    wrapper.appendChild(hiddenInput);
    wrapper.appendChild(button);
    if (nameLabel) wrapper.appendChild(nameLabel);
    input.replaceWith(wrapper);

    return hiddenInput;
}

export function initSwatchPickers() {
    injectStyle();
    document.querySelectorAll('input[type="color"]').forEach(el => initSwatchPicker(el));
    document.addEventListener('click', () => {
        document.querySelectorAll('.swatch-popup').forEach(p => { p.style.display = 'none'; });
    });
}

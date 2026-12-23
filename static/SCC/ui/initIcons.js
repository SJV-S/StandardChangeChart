import { icons } from './icons.js';

let iconTooltip = null;

function getTooltipEl() {
    if (!iconTooltip) {
        iconTooltip = document.createElement('div');
        iconTooltip.style.cssText = 'position:fixed;z-index:10001;max-width:280px;display:none;transition:opacity 0.15s;pointer-events:none;white-space:pre-wrap;';
        document.body.appendChild(iconTooltip);
    }
    return iconTooltip;
}

/**
 * @param {HTMLElement} el
 * @param {(() => string)|null} [textFn]
 * @param {{html?: boolean, maxWidth?: number, delay?: number, light?: boolean, hideOnClick?: boolean}} [options]
 */
export function attachTooltip(el, textFn = null, options = {}) {
    const tooltip = getTooltipEl();
    const { html = false, maxWidth = 280, delay = 0, light = false, hideOnClick = false } = options;
    let showTimer = null;

    function show() {
        const text = textFn ? textFn() : el.dataset.tooltip;
        if (!text) return;

        // Set on every hover — the tooltip element is a singleton shared by all callers.
        tooltip.className = light
            ? 'px-3 py-1.5 text-xs text-gray-700 bg-white border border-brand rounded shadow-lg'
            : 'px-3 py-1.5 text-xs text-white bg-gray-800 rounded shadow-lg';
        tooltip.style.maxWidth = maxWidth + 'px';
        // pre-wrap keeps manual line breaks in plain-text tooltips, but would also
        // preserve source indentation in markup — normalize it for html mode.
        tooltip.style.whiteSpace = html ? 'normal' : 'pre-wrap';
        if (html) tooltip.innerHTML = text;
        else      tooltip.textContent = text;
        tooltip.style.display = 'block';
        tooltip.style.opacity = '0';

        const rect = el.getBoundingClientRect();
        const tw = tooltip.offsetWidth;
        const th = tooltip.offsetHeight;
        const left = Math.max(8, Math.min(rect.left + rect.width / 2 - tw / 2, window.innerWidth - tw - 8));
        const topAbove = rect.top - th - 8;
        const top = topAbove < 8 ? rect.bottom + 8 : topAbove;

        tooltip.style.left = left + 'px';
        tooltip.style.top = top + 'px';
        tooltip.style.opacity = '1';
    }

    el.addEventListener('mouseenter', () => {
        clearTimeout(showTimer);
        if (delay > 0) showTimer = setTimeout(show, delay);
        else show();
    });

    function hide() {
        clearTimeout(showTimer);
        tooltip.style.opacity = '0';
        tooltip.style.display = 'none';
    }

    el.addEventListener('mouseleave', hide);
    if (hideOnClick) el.addEventListener('click', hide);
}

export function initIcons() {
    document.querySelectorAll('[data-icon]').forEach(el => {
        const iconName = el.dataset.icon;
        if (!icons[iconName]) return;

        if (el.dataset.tooltip !== undefined) {
            const wasHidden = el.hidden;
            el.classList.add('cursor-help', 'text-gray-400', 'hover:text-gray-500', 'inline-flex');
            if (wasHidden) el.style.display = 'none';
            el.innerHTML = icons[iconName]();

            attachTooltip(el);
            el.addEventListener('click', e => e.stopPropagation());
        } else {
            el.innerHTML = icons[iconName]();
        }
    });

    document.querySelectorAll('[data-tooltip]:not([data-icon])').forEach(el => {
        attachTooltip(el, null, { hideOnClick: true });
    });
}

const CLOSE_ICON = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M15 5L5 15M5 5L15 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
</svg>`;

/**
 * @param {string} id
 * @returns {string}
 */
export function modalCloseButtonMarkup(id) {
    return `<button type="button" id="${id}" class="btn-icon modal-close" title="Close" aria-label="Close">${CLOSE_ICON}</button>`;
}

/**
 * @param {Function} onClose
 * @param {string} [id]
 * @returns {HTMLButtonElement}
 */
export function createModalCloseButton(onClose, id) {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (id) btn.id = id;
    btn.className = 'btn-icon modal-close';
    btn.title = 'Close';
    btn.setAttribute('aria-label', 'Close');
    btn.innerHTML = CLOSE_ICON;
    btn.addEventListener('click', onClose);
    return btn;
}

/**
 * @param {string} title
 * @param {Function|null} onClose
 * @returns {{header: HTMLDivElement, title: HTMLHeadingElement}}
 */
export function createModalHeader(title, onClose) {
    const header = document.createElement('div');
    header.className = 'modal-header';
    const heading = document.createElement('h3');
    heading.className = 'modal-title';
    heading.textContent = title;
    header.appendChild(heading);
    if (onClose) header.appendChild(createModalCloseButton(onClose));
    return { header, title: heading };
}


/**
 * @param {HTMLElement} overlay
 * @param {Function} hideFn
 */
export function setupModalClose(overlay, hideFn) {
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) hideFn();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay.style.display !== 'none') {
            hideFn();
        }
    });
}

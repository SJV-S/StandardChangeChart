
import { COLORS, LAYOUT, TIMING_MS, LIMITS } from '../config.js';

const activeToasts = {};
const anchoredToasts = new Map();
const openErrors = [];

const CARD_CLASSES = "fixed z-[10000] box-border bg-white rounded-lg shadow-lg ring-1 ring-gray-900/5 max-w-[min(360px,calc(100vw-40px))] font-['Open_Sans',sans-serif] text-sm text-gray-700 pointer-events-auto";
const ERROR_ICON = `<svg class="shrink-0 mt-0.5 text-red-600" width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="1.75"/>
    <path d="M10 6v5M10 14h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
</svg>`;
const ANCHOR_GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;

/**
 * @param {Function} onDismiss
 * @returns {HTMLButtonElement}
 */
function createDismissButton(onDismiss) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Close');
    btn.className = 'btn-icon absolute top-1 right-1';
    btn.innerHTML = `<svg viewBox="0 0 20 20" fill="none">
        <path d="M15 5L5 15M5 5L15 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    </svg>`;
    btn.addEventListener('click', onDismiss);
    return btn;
}

/**
 * @param {string} position
 * @returns {Object}
 */
function getPositionOffsets(position) {
    switch (position) {
        case 'top-right':
            return { top: 10, right: 10, left: null, bottom: null };
        case 'top-left':
            return { top: 10, right: null, left: 10, bottom: null };
        case 'bottom-right':
            return { top: null, right: 10, left: null, bottom: 10 };
        case 'bottom-left':
            return { top: null, right: null, left: 10, bottom: 10 };
        case 'left-of-menu': {
            const menu = document.getElementById('counter-overlay');
            const menuRight = menu ? menu.getBoundingClientRect().right : 0;
            return { top: 10, right: null, left: Math.max(10, menuRight + 10), bottom: null };
        }
        default:
            return { top: 10, right: 10, left: null, bottom: null };
    }
}

/** @param {string} position */
function ensureTrackingArray(position) {
    if (!activeToasts[position]) {
        activeToasts[position] = [];
    }
}

const TOAST_GAP = LAYOUT.TOAST_GAP;

/** @param {string} position */
function repositionToasts(position) {
    const toasts = activeToasts[position] || [];
    const isBottomPosition = position.startsWith('bottom');
    const side = isBottomPosition ? 'bottom' : 'top';
    const base = getPositionOffsets(position)[side];
    let offset = 0;

    toasts.forEach((toast) => {
        const height = toast.offsetHeight || toast._expectedHeight || LAYOUT.TOAST_EXPECTED_HEIGHT;
        if (toast._keepsPlace && toast._placed) {
            offset = Math.max(offset, parseFloat(toast.style[side]) - base);
        }
        toast.style[side] = `${base + offset}px`;
        toast.style[isBottomPosition ? 'top' : 'bottom'] = 'auto';
        offset += height + TOAST_GAP;
    });
}

/**
 * @param {HTMLElement} toast
 * @param {string} position
 */
function untrackToast(toast, position) {
    if (!activeToasts[position]) return;

    const index = activeToasts[position].indexOf(toast);
    if (index > -1) {
        activeToasts[position].splice(index, 1);
        repositionToasts(position);
    }
}

/**
 * @param {?HTMLElement} anchor
 * @returns {boolean}
 */
function isShown(anchor) {
    if (!anchor?.isConnected) return false;
    const rect = anchor.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}

/**
 * @param {HTMLElement} toast
 * @param {HTMLElement} anchor
 */
function placeNextTo(toast, anchor) {
    // A window that is drawn anew takes the control away, but what was said about it still has to be read.
    if (!anchor.isConnected && !toast._keepsPlace) return;
    if (!isShown(anchor)) {
        toast.style.visibility = 'hidden';
        return;
    }
    toast.style.visibility = '';
    const rect = anchor.getBoundingClientRect();
    const width = toast.offsetWidth;
    const height = toast.offsetHeight;
    const below = rect.bottom + ANCHOR_GAP_PX;
    const above = rect.top - ANCHOR_GAP_PX - height;
    const fitsBelow = below + height <= window.innerHeight - VIEWPORT_MARGIN_PX;
    const top = fitsBelow || above < VIEWPORT_MARGIN_PX ? below : above;
    const maxTop = Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - VIEWPORT_MARGIN_PX - height);
    const maxLeft = Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - VIEWPORT_MARGIN_PX - width);
    toast.style.top = `${Math.min(top, maxTop)}px`;
    toast.style.left = `${Math.min(Math.max(rect.left, VIEWPORT_MARGIN_PX), maxLeft)}px`;
}

let followFrame = null;

function followAnchors() {
    followFrame = null;
    if (anchoredToasts.size === 0) return;
    anchoredToasts.forEach((toast, anchor) => placeNextTo(toast, anchor));
    followFrame = requestAnimationFrame(followAnchors);
}

/**
 * @param {Object} options
 * @param {string} options.message
 * @param {Array<Object>} [options.buttons]
 * @param {'info'|'refusal'|'error'} [options.type='info']
 * @param {HTMLElement} [options.anchor]
 * @param {string} [options.layout='vertical']
 * @param {number} [options.duration]
 * @param {Object} [options.stateRef]
 * @param {string} [options.stateRef.key='toastElement']
 * @param {string} [options.position='left-of-menu']
 * @param {HTMLElement} [options.extra] shown between the message and the buttons
 * @returns {HTMLElement}
 */
function createToast(options) {
    const {
        message,
        extra = null,
        buttons = [],
        type = 'info',
        anchor = null,
        layout = 'vertical',
        stateRef = null,
        position = 'left-of-menu'
    } = options;
    const isError = type === 'error';
    const duration = isError ? null : (options.duration ?? (type === 'refusal' ? TIMING_MS.REFUSAL_MESSAGE : null));
    const anchored = isShown(anchor);
    const sameError = isError && !anchored && openErrors.find(open => open.dataset.position === position && open.messageElement.textContent === message);
    if (sameError) return sameError;

    const isRightSide = position === 'top-right' || position === 'bottom-right';
    const slideDirection = isRightSide ? 'calc(100% + 10px)' : 'calc(-100% - 10px)';
    const baseOffsets = getPositionOffsets(position);
    const rightValue = !anchored && baseOffsets.right !== null ? `${baseOffsets.right}px` : 'auto';
    const leftValue = !anchored && baseOffsets.left !== null ? `${baseOffsets.left}px` : 'auto';

    const toast = document.createElement('div');
    toast.setAttribute('data-toast', 'true');
    toast.setAttribute('role', isError ? 'alert' : 'status');
    toast.dataset.position = anchored ? 'anchored' : position;
    if (isError) toast.dataset.toastType = 'error';

    const isVerticalButtons = layout === 'vertical-buttons';
    const layoutClasses = layout === 'horizontal' ? 'items-center gap-3' : 'flex-col gap-3 min-w-[200px]';
    toast.className = `${CARD_CLASSES} flex px-4 py-3 pr-11 ${layoutClasses}`;
    toast.style.top = 'auto';
    toast.style.bottom = 'auto';
    toast.style.right = rightValue;
    toast.style.left = leftValue;
    toast.style.opacity = '0';
    toast.style.transform = anchored ? 'none' : `translateX(${slideDirection})`;
    toast.style.transition = `transform ${TIMING_MS.TOAST_ANIMATION}ms ease-out, opacity ${TIMING_MS.TOAST_ANIMATION}ms ease-out, top 0.2s ease-out`;

    const messageElement = document.createElement((layout === 'horizontal' && !isVerticalButtons) ? 'span' : 'div');
    messageElement.textContent = message;
    messageElement.className = 'min-w-0 [overflow-wrap:anywhere]';

    toast.appendChild(createDismissButton(() => { toast.remove(); }));
    if (isError) {
        const messageRow = document.createElement('div');
        messageRow.className = 'flex items-start gap-2 min-w-0';
        messageRow.innerHTML = ERROR_ICON;
        messageRow.appendChild(messageElement);
        toast.appendChild(messageRow);
    } else {
        toast.appendChild(messageElement);
    }
    toast.messageElement = messageElement;
    if (extra) toast.appendChild(extra);

    if (buttons.length > 0) {
        const buttonContainer = (layout === 'horizontal')
            ? toast
            : document.createElement('div');

        if (layout === 'vertical' || isVerticalButtons) {
            buttonContainer.className = isVerticalButtons ? 'flex flex-col gap-2' : 'flex flex-wrap justify-end gap-2';
        }

        buttons.forEach(buttonConfig => {
            const wrappedConfig = {
                ...buttonConfig,
                onClick: () => {
                    toast.remove();
                    if (buttonConfig.onClick) setTimeout(buttonConfig.onClick, 0);
                }
            };
            const button = createButton(wrappedConfig);
            buttonContainer.appendChild(button);
        });

        if (layout === 'vertical' || isVerticalButtons) {
            toast.appendChild(buttonContainer);
        }
    }

    toast._expectedHeight = LAYOUT.TOAST_EXPECTED_HEIGHT;
    toast._keepsPlace = buttons.length > 0;

    const originalRemove = toast.remove.bind(toast);
    if (anchored) {
        anchoredToasts.get(anchor)?.remove();
        anchoredToasts.set(anchor, toast);
        document.body.appendChild(toast);
        placeNextTo(toast, anchor);
        if (followFrame === null) followFrame = requestAnimationFrame(followAnchors);
        toast.remove = () => {
            if (anchoredToasts.get(anchor) === toast) anchoredToasts.delete(anchor);
            forgetError(toast);
            originalRemove();
        };
    } else {
        ensureTrackingArray(position);
        activeToasts[position].push(toast);
        document.body.appendChild(toast);
        repositionToasts(position);
        toast.remove = () => {
            untrackToast(toast, position);
            forgetError(toast);
            originalRemove();
        };
    }
    if (isError) openErrors.push(toast);

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            toast.style.opacity = '1';
            toast.style.transform = anchored ? 'none' : 'translateX(0)';
            if (!anchored) repositionToasts(position);
            toast._placed = true;
        });
    });

    if (stateRef && stateRef.state) {
        const key = stateRef.key || 'toastElement';
        stateRef.state[key] = toast;
    }

    if (duration && duration > 0) {
        setTimeout(() => {
            toast.remove();
        }, duration);
    }

    return toast;
}

/** @param {HTMLElement} toast */
function forgetError(toast) {
    const index = openErrors.indexOf(toast);
    if (index > -1) openErrors.splice(index, 1);
}

/**
 * @param {{label: string, onClick?: Function, type?: 'primary'|'brand'|'secondary', backgroundColor?: string, id?: string}} config
 * @returns {HTMLButtonElement}
 */
function createButton(config) {
    const { label, onClick, type = 'secondary', backgroundColor, id } = config;

    const button = document.createElement('button');
    if (id) {
        button.id = id;
    }
    button.type = 'button';
    button.textContent = label;

    const kind = backgroundColor === COLORS.ERROR ? 'btn-danger-solid'
        : (type === 'primary' || type === 'brand') ? 'btn-primary'
        : 'btn-secondary';
    button.className = `btn ${kind}`;
    button.onclick = onClick;

    return button;
}

/**
 * @param {HTMLElement} toast
 * @param {string} newMessage
 */
function updateToastMessage(toast, newMessage) {
    if (toast && toast.messageElement) {
        toast.messageElement.textContent = newMessage;
    }
}

function removeAllToasts() {
    document.querySelectorAll('[data-toast]').forEach(el => el.remove());
    Object.keys(activeToasts).forEach(position => {
        activeToasts[position] = [];
    });
}

/**
 * @param {Object} options
 * @param {string} options.message
 * @param {Function} options.onCancel
 * @param {Object} [options.stateRef]
 * @param {string} [options.position='left-of-menu']
 * @param {HTMLElement} [options.anchor]
 * @returns {HTMLElement}
 */
function createInfoToast(options) {
    return createToast({
        message: options.message,
        buttons: [
            {
                label: 'Cancel',
                onClick: options.onCancel,
                type: 'secondary'
            }
        ],
        layout: 'horizontal',
        stateRef: options.stateRef,
        position: options.position,
        anchor: options.anchor
    });
}

/**
 * @param {Object} options
 * @param {string} options.message
 * @param {Function} options.onYes
 * @param {Function} [options.onNo]
 * @param {string} [options.yesLabel='Yes']
 * @param {string} [options.noLabel='No']
 * @param {Object} [options.stateRef]
 * @param {string} [options.primaryColor=COLORS.BRAND]
 * @param {string} [options.position='left-of-menu']
 * @param {HTMLElement} [options.anchor]
 * @returns {HTMLElement}
 */
function createConfirmToast(options) {
    return createToast({
        message: options.message,
        extra: options.extra,
        buttons: [
            {
                label: options.noLabel || 'No',
                onClick: options.onNo,
                type: 'secondary'
            },
            {
                label: options.yesLabel || 'Yes',
                onClick: options.onYes,
                type: 'primary',
                backgroundColor: options.primaryColor || COLORS.BRAND
            }
        ],
        layout: 'vertical',
        stateRef: options.stateRef,
        position: options.position,
        anchor: options.anchor
    });
}

/**
 * @param {Object} options
 * @param {string} options.title
 * @param {string} options.placeholder
 * @param {Function} options.onSubmit
 * @param {Function} options.onCancel
 * @param {number} [options.maxLength=50]
 * @param {boolean} [options.singleLine=false] Enter submits, and there has to be some text
 * @param {Object} [options.stateRef]
 * @param {string} [options.position='top-right']
 * @param {Object} [options.checkbox]
 * @param {string} [options.checkbox.question]
 * @param {string} [options.checkbox.label]
 * @param {boolean} [options.checkbox.defaultChecked=false]
 * @returns {HTMLElement}
 */
function createTextInputDialog(options) {
    const {
        title,
        placeholder = 'Enter text...',
        onSubmit,
        onCancel,
        maxLength = LIMITS.TEXT_INPUT_MAX_LENGTH,
        singleLine = false,
        stateRef = null,
        position = 'left-of-menu',
        checkbox = null
    } = options;

    ensureTrackingArray(position);
    const baseOffsets = getPositionOffsets(position);
    const isBottomPosition = position.startsWith('bottom');
    const isRightSide = position === 'top-right' || position === 'bottom-right';

    let stackOffset = 0;
    activeToasts[position].forEach(existingToast => {
        const height = existingToast.offsetHeight || existingToast._expectedHeight || LAYOUT.TOAST_EXPECTED_HEIGHT;
        stackOffset += height + TOAST_GAP;
    });

    const topValue = isBottomPosition ? 'auto' : `${baseOffsets.top + stackOffset}px`;
    const bottomValue = isBottomPosition ? `${baseOffsets.bottom + stackOffset}px` : 'auto';
    const rightValue = baseOffsets.right !== null ? `${baseOffsets.right}px` : 'auto';
    const leftValue = baseOffsets.left !== null ? `${baseOffsets.left}px` : 'auto';
    const slideDirection = isRightSide ? 'calc(100% + 10px)' : 'calc(-100% - 10px)';

    const overlay = document.createElement('div');
    overlay.setAttribute('data-toast', 'true');
    overlay.dataset.position = position;

    overlay.className = `${CARD_CLASSES} min-w-[250px] px-5 py-4 [overflow-wrap:anywhere]`;
    overlay.style.top = topValue;
    overlay.style.bottom = bottomValue;
    overlay.style.right = rightValue;
    overlay.style.left = leftValue;
    overlay.style.opacity = '0';
    overlay.style.transform = `translateX(${slideDirection})`;
    overlay.style.transition = `transform ${TIMING_MS.TOAST_ANIMATION}ms ease-out, opacity ${TIMING_MS.TOAST_ANIMATION}ms ease-out, top 0.2s ease-out`;

    const heading = document.createElement('h3');
    heading.className = 'm-0 mb-2.5 pr-11 text-sm font-semibold text-gray-700';
    heading.textContent = title;

    const dismissBtnDialog = createDismissButton(() => { overlay.remove(); if (onCancel) onCancel(); });

    const input = document.createElement(singleLine ? 'input' : 'textarea');
    if (!singleLine) input.rows = 3;
    input.className = 'field block w-full mb-2.5 font-[inherit] resize-none overflow-hidden';
    input.placeholder = placeholder;
    input.maxLength = maxLength;

    const autoGrow = () => {
        input.style.height = 'auto';
        input.style.height = `${input.scrollHeight}px`;
        repositionToasts(position);
    };
    if (!singleLine) input.addEventListener('input', autoGrow);

    const hint = document.createElement('div');
    hint.className = '-mt-1.5 mb-2.5 text-xs text-gray-500';
    hint.textContent = 'Ctrl+Enter to submit';

    let checkboxInput = null;
    let checkboxRow = null;
    if (checkbox) {
        checkboxRow = document.createElement('div');
        checkboxRow.className = 'flex items-center justify-between gap-2.5 mb-2.5';

        const questionSpan = document.createElement('span');
        questionSpan.textContent = checkbox.question || '';

        const labelEl = document.createElement('label');
        labelEl.className = 'inline-flex items-center gap-1.5 cursor-pointer select-none';

        checkboxInput = document.createElement('input');
        checkboxInput.type = 'checkbox';
        checkboxInput.checked = Boolean(checkbox.defaultChecked);
        checkboxInput.className = 'm-0 cursor-pointer';

        const labelText = document.createElement('span');
        labelText.textContent = checkbox.label || 'Yes';

        labelEl.append(checkboxInput, labelText);
        checkboxRow.append(questionSpan, labelEl);
    }

    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'flex justify-end gap-2';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'btn btn-primary';
    submitBtn.textContent = 'Submit';
    if (singleLine) {
        submitBtn.disabled = true;
        input.addEventListener('input', () => { submitBtn.disabled = !input.value.trim(); });
    }

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';

    buttonContainer.appendChild(cancelBtn);
    buttonContainer.appendChild(submitBtn);
    overlay.appendChild(dismissBtnDialog);
    overlay.appendChild(heading);
    overlay.appendChild(input);
    if (!singleLine) overlay.appendChild(hint);
    if (checkboxRow) overlay.appendChild(checkboxRow);
    overlay.appendChild(buttonContainer);

    overlay._expectedHeight = LAYOUT.TOAST_EXPECTED_HEIGHT;
    overlay._keepsPlace = true;
    activeToasts[position].push(overlay);
    document.body.appendChild(overlay);

    const originalRemove = overlay.remove.bind(overlay);
    overlay.remove = () => {
        untrackToast(overlay, position);
        originalRemove();
    };

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            overlay.style.opacity = '1';
            overlay.style.transform = 'translateX(0)';
            repositionToasts(position);
            overlay._placed = true;
        });
    });

    if (stateRef && stateRef.state) {
        const key = stateRef.key || 'textInputOverlay';
        stateRef.state[key] = overlay;
    }

    input.focus();

    submitBtn.addEventListener('click', () => {
        const text = input.value.trim();
        onSubmit(text, checkboxInput ? checkboxInput.checked : false);
    });

    cancelBtn.addEventListener('click', onCancel);

    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || (singleLine && !event.isComposing))) {
            event.preventDefault();
            if (submitBtn.disabled) return;
            const text = input.value.trim();
            onSubmit(text, checkboxInput ? checkboxInput.checked : false);
        } else if (event.key === 'Escape') {
            onCancel();
        }
    });

    return overlay;
}


/**
 * @param {Object} options
 * @param {Function} options.onLeft
 * @param {Function} options.onRight
 * @param {string} [options.color=COLORS.BRAND]
 * @param {Object} [options.stateRef]
 * @returns {HTMLElement}
 */
function createArrowControls(options) {
    const {
        onLeft,
        onRight,
        color = COLORS.BRAND,
        stateRef = null
    } = options;

    const arrowDiv = document.createElement('div');
    arrowDiv.style.cssText = `
        position: fixed;
        bottom: 20px;
        left: 0;
        right: 0;
        display: flex;
        justify-content: space-between;
        padding: 0 20px;
        z-index: 9999;
        pointer-events: none;
    `;

    const leftArrow = document.createElement('button');
    leftArrow.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="32" height="32" fill="white">
            <path d="M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z"/>
        </svg>
    `;
    leftArrow.style.cssText = `
        width: 60px;
        height: 60px;
        background: ${color};
        color: white;
        border: none;
        border-radius: 8px;
        cursor: pointer;
        pointer-events: auto;
        box-shadow: 0 4px 6px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        justify-content: center;
    `;

    const rightArrow = document.createElement('button');
    rightArrow.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="32" height="32" fill="white">
            <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/>
        </svg>
    `;
    rightArrow.style.cssText = `
        width: 60px;
        height: 60px;
        background: ${color};
        color: white;
        border: none;
        border-radius: 8px;
        cursor: pointer;
        pointer-events: auto;
        box-shadow: 0 4px 6px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        justify-content: center;
    `;

    leftArrow.addEventListener('click', (e) => {
        e.stopPropagation();
        onLeft();
    });

    rightArrow.addEventListener('click', (e) => {
        e.stopPropagation();
        onRight();
    });

    arrowDiv.appendChild(leftArrow);
    arrowDiv.appendChild(rightArrow);
    document.body.appendChild(arrowDiv);

    if (stateRef && stateRef.state) {
        const key = stateRef.key || 'arrowControls';
        stateRef.state[key] = arrowDiv;
    }

    return arrowDiv;
}

export {
    createToast,
    updateToastMessage,
    removeAllToasts,
    createInfoToast,
    createConfirmToast,
    createTextInputDialog,
    createArrowControls
};

/** @param {string} text @param {string} message */
export async function copyText(text, message) {
    try {
        await navigator.clipboard.writeText(text);
        createToast({ message, duration: 5000, position: 'top-right' });
    } catch (err) {
        console.warn('Copying failed:', err);
        createToast({ message: `It couldn't be copied: ${text}`, buttons: [{ label: 'Copy', onClick: () => copyText(text, message) }], position: 'top-right' });
    }
}

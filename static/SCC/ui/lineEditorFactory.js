/**
 * @param {Object} config
 * @param {string} config.id
 * @param {string} config.stateKey
 * @param {string} config.styleChangedEvent
 * @param {Function} [config.getTitle]
 * @param {Function} [config.buildLead] a section above the color, like the ones of buildSections
 * @param {Function} [config.buildSections] the rows it returns as aside form a second column
 * @param {() => boolean} [config.sideBySide] whether that column stands beside the first in a wide window
 */

import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { DASH_OPTIONS } from '../config.js';
import { setupModalClose, createModalHeader } from './modalHelpers.js';
import { initSwatchPicker } from './swatchPicker.js';
import { icons } from './icons.js';
import { removeLine } from '../lines/allLines.js';
import { isRange, bandsOf } from '../engine/lines.js';

export function createLineEditor(config) {
    let modalOverlay = null;
    let colorInput = null;
    let widthInput = null;
    let dashSelect = null;
    let titleEl = null;
    let activeLineId = null;
    let opened = null;
    let saved = null;
    let noted = null;
    let lineOnlyRows = [];
    let sections = [];
    let columns = null;

    const activeLineText = () => (activeLineId == null ? undefined : JSON.stringify(chartState[config.stateKey][activeLineId]));

    const saveChanges = () => {
        const text = activeLineText();
        if (!text || text === saved) return;
        saved = text;
        eventBus.emit(config.styleChangedEvent, { lineId: activeLineId });
    };
    eventBus.subscribe(EVENTS.STORAGE_SAVE_REQUESTED, saveChanges);

    const noteEdit = () => {
        const text = activeLineText();
        if (!text || text === noted) return;
        noted = text;
        eventBus.emit(EVENTS.LINE_EDITED, { lineId: activeLineId });
    };

    const discardSelection = () => {
        activeLineId = null;
        if (modalOverlay) modalOverlay.style.display = 'none';
    };
    eventBus.subscribe(EVENTS.LINE_REMOVED, ({ lineType, lineId }) => {
        if (lineType === config.stateKey && String(lineId) === String(activeLineId)) discardSelection();
    }, true);
    for (const event of [EVENTS.STORAGE_CHART_LOADED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED]) {
        eventBus.subscribe(event, discardSelection);
    }

    function getActiveStyle() {
        if (activeLineId == null) return null;
        const metadata = chartState[config.stateKey][activeLineId];
        if (!metadata) return null;
        return metadata.style;
    }

    function createModal() {
        modalOverlay = document.createElement('div');
        modalOverlay.id = config.id;
        modalOverlay.className = 'fixed inset-0 bg-black/50 z-[9999] flex items-center justify-center';
        modalOverlay.style.display = 'none';

        const content = document.createElement('div');
        content.className = 'modal-shell w-auto min-w-[280px] max-w-[90vw]';

        const modalHeader = createModalHeader('', hideModal);
        titleEl = modalHeader.title;

        const colorRow = document.createElement('div');
        colorRow.className = 'mb-3';

        const colorLabel = document.createElement('label');
        colorLabel.className = 'block text-sm text-gray-500 mb-1';
        colorLabel.textContent = 'Color';

        colorInput = document.createElement('input');
        colorInput.type = 'color';
        colorInput.className = 'w-full h-10 border border-gray-400 rounded-md cursor-pointer';
        colorRow.appendChild(colorLabel);
        colorRow.appendChild(colorInput);
        colorInput = initSwatchPicker(colorInput);

        colorInput.addEventListener('input', (e) => {
            const style = getActiveStyle();
            if (style) style.color = e.target.value;
        });

        const widthRow = document.createElement('div');
        widthRow.className = 'mb-3';

        const widthLabel = document.createElement('label');
        widthLabel.className = 'block text-sm text-gray-500 mb-1';
        widthLabel.textContent = 'Width';

        widthInput = document.createElement('input');
        widthInput.type = 'number';
        widthInput.min = '0.5';
        widthInput.max = '8';
        widthInput.step = '0.5';
        widthInput.className = 'field w-full';

        widthInput.addEventListener('change', (e) => {
            const style = getActiveStyle();
            if (!style) return;
            const value = parseFloat(e.target.value) || 2;
            style.width = Math.max(0.5, Math.min(8, value));
            e.target.value = style.width;
            e.target.blur();
        });

        widthRow.appendChild(widthLabel);
        widthRow.appendChild(widthInput);

        const dashRow = document.createElement('div');
        dashRow.className = 'mb-4';

        const dashLabel = document.createElement('label');
        dashLabel.className = 'block text-sm text-gray-500 mb-1';
        dashLabel.textContent = 'Dash Style';

        dashSelect = document.createElement('select');
        dashSelect.className = 'select w-full';
        DASH_OPTIONS.forEach(opt => {
            const option = document.createElement('option');
            option.value = opt.value;
            option.textContent = opt.label;
            dashSelect.appendChild(option);
        });

        dashSelect.addEventListener('change', (e) => {
            const style = getActiveStyle();
            if (style) style.dash = e.target.value;
            e.target.blur();
        });

        dashRow.appendChild(dashLabel);
        dashRow.appendChild(dashSelect);

        lineOnlyRows = [widthRow, dashRow];
        const context = { getActiveStyle, getActiveLineId: () => activeLineId, getOpened: () => JSON.parse(opened), refresh: () => fill() };
        const lead = config.buildLead?.(context);
        const rest = config.buildSections?.(context);
        sections = [lead, rest].filter(Boolean);

        content.appendChild(modalHeader.header);
        const rows = [...(lead?.elements ?? []), colorRow, widthRow, dashRow, ...(rest?.elements ?? [])];
        if (rest?.aside) {
            columns = document.createElement('div');
            columns.append(...[rows, rest.aside].map(elements => {
                const column = document.createElement('div');
                column.className = 'flex flex-col';
                column.append(...elements);
                return column;
            }));
            content.appendChild(columns);
        } else {
            content.append(...rows);
        }

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'btn btn-secondary';
        closeBtn.textContent = 'Close';
        closeBtn.addEventListener('click', hideModal);

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-danger modal-footer-start';
        deleteBtn.innerHTML = icons.otherTrash(16);
        deleteBtn.querySelector('svg').classList.add('fill-current');
        deleteBtn.append('Delete');
        deleteBtn.addEventListener('click', () => {
            if (activeLineId != null) removeLine(config.stateKey, activeLineId);
        });

        const footer = document.createElement('div');
        footer.className = 'modal-footer';
        footer.append(deleteBtn, closeBtn);
        content.appendChild(footer);
        modalOverlay.appendChild(content);
        for (const type of ['input', 'change', 'click', 'focusout']) content.addEventListener(type, noteEdit);

        setupModalClose(modalOverlay, hideModal);

        document.body.appendChild(modalOverlay);
    }

    function hideModal() {
        if (modalOverlay) modalOverlay.style.display = 'none';

        saveChanges();
        activeLineId = null;
    }

    /**
     * @param {number|string} lineId
     * @param {{focusLabel?: boolean}} [options]
     */
    function show(lineId, options = {}) {
        if (!modalOverlay) createModal();

        activeLineId = lineId;
        const metadata = chartState[config.stateKey][lineId];
        if (!metadata) return;
        opened = saved = noted = JSON.stringify(metadata);
        modalOverlay.style.display = 'flex';
        fill(options);
    }

    /** @param {{focusLabel?: boolean}} [options] */
    function fill(options = {}) {
        const metadata = chartState[config.stateKey][activeLineId];
        if (!metadata) return;

        if (config.getTitle) {
            titleEl.textContent = config.getTitle(metadata);
        } else {
            titleEl.textContent = 'Edit Line';
        }

        if (columns) columns.className = config.sideBySide?.() ? 'md:grid md:grid-cols-[17rem_17rem] md:gap-x-8' : '';
        const style = metadata.style;
        colorInput.value = style.color;
        widthInput.value = style.width;
        dashSelect.value = style.dash;
        for (const row of lineOnlyRows) row.hidden = isRange(metadata);

        for (const section of sections) section.onShow?.(metadata, style, options);
    }

    return { show };
}

export function buildLabelSection(stateKey) {
    let textInput, fontColorInput, fontSizeInput;

    function build({ getActiveStyle, getActiveLineId }) {
        const divider = document.createElement('div');
        divider.className = 'border-t border-gray-200 my-4';

        const sectionLabel = document.createElement('div');
        sectionLabel.className = 'text-sm font-semibold text-gray-600 mb-3 text-center';
        sectionLabel.textContent = 'Label';

        const textRow = document.createElement('div');
        textRow.className = 'mb-3';
        const textLabel = document.createElement('label');
        textLabel.className = 'block text-sm text-gray-500 mb-1';
        textLabel.textContent = 'Text';
        textInput = document.createElement('textarea');
        textInput.rows = 2;
        textInput.className = 'field w-full resize-none overflow-hidden';
        const autoGrowTextInput = () => {
            textInput.style.height = 'auto';
            textInput.style.height = `${textInput.scrollHeight}px`;
        };
        textInput.addEventListener('input', (e) => {
            const lineId = getActiveLineId();
            if (lineId == null) return;
            const metadata = chartState[stateKey][lineId];
            if (metadata) metadata.text = e.target.value;
            autoGrowTextInput();
        });
        textRow.appendChild(textLabel);
        textRow.appendChild(textInput);

        const fontColorRow = document.createElement('div');
        fontColorRow.className = 'mb-3';
        const fontColorLabel = document.createElement('label');
        fontColorLabel.className = 'block text-sm text-gray-500 mb-1';
        fontColorLabel.textContent = 'Color';
        fontColorInput = document.createElement('input');
        fontColorInput.type = 'color';
        fontColorInput.className = 'w-full h-10 border border-gray-400 rounded-md cursor-pointer';
        fontColorRow.appendChild(fontColorLabel);
        fontColorRow.appendChild(fontColorInput);
        fontColorInput = initSwatchPicker(fontColorInput);
        fontColorInput.addEventListener('input', (e) => {
            const style = getActiveStyle();
            if (style) style.fontColor = e.target.value;
        });

        const fontSizeRow = document.createElement('div');
        fontSizeRow.className = 'mb-4';
        const fontSizeLabel = document.createElement('label');
        fontSizeLabel.className = 'block text-sm text-gray-500 mb-1';
        fontSizeLabel.textContent = 'Size';
        fontSizeInput = document.createElement('input');
        fontSizeInput.type = 'number';
        fontSizeInput.min = '6';
        fontSizeInput.max = '24';
        fontSizeInput.step = '1';
        fontSizeInput.className = 'field w-full';
        fontSizeInput.addEventListener('change', (e) => {
            const style = getActiveStyle();
            if (!style) return;
            const value = parseInt(e.target.value) || 12;
            style.fontSize = Math.max(6, Math.min(24, value));
            e.target.value = style.fontSize;
            e.target.blur();
        });
        fontSizeRow.appendChild(fontSizeLabel);
        fontSizeRow.appendChild(fontSizeInput);

        return {
            elements: [divider, sectionLabel, textRow, fontColorRow, fontSizeRow],
            onShow(metadata, style, { focusLabel = false } = {}) {
                textInput.value = metadata.text || '';
                autoGrowTextInput();
                fontColorInput.value = style.fontColor;
                fontSizeInput.value = style.fontSize;
                if (focusLabel) textInput.focus();
            }
        };
    }

    return build;
}

export function buildBounceSection() {
    let bounceContainer, bounceColorInput, bounceWidthInput, bounceDashSelect;

    function build({ getActiveStyle }) {
        bounceContainer = document.createElement('div');
        bounceContainer.style.display = 'none';

        const divider = document.createElement('div');
        divider.className = 'border-t border-gray-200 my-4';

        const sectionLabel = document.createElement('div');
        sectionLabel.className = 'text-sm font-semibold text-gray-600 mb-3 text-center';
        sectionLabel.textContent = 'Bounce Envelope';

        const colorRow = document.createElement('div');
        colorRow.className = 'mb-3';
        const colorLabel = document.createElement('label');
        colorLabel.className = 'block text-sm text-gray-500 mb-1';
        colorLabel.textContent = 'Color';
        bounceColorInput = document.createElement('input');
        bounceColorInput.type = 'color';
        bounceColorInput.className = 'w-full h-10 border border-gray-400 rounded-md cursor-pointer';
        colorRow.appendChild(colorLabel);
        colorRow.appendChild(bounceColorInput);
        bounceColorInput = initSwatchPicker(bounceColorInput);
        bounceColorInput.addEventListener('input', (e) => {
            const style = getActiveStyle();
            if (style) style.bounceColor = e.target.value;
        });

        const widthRow = document.createElement('div');
        widthRow.className = 'mb-3';
        const widthLabel = document.createElement('label');
        widthLabel.className = 'block text-sm text-gray-500 mb-1';
        widthLabel.textContent = 'Width';
        bounceWidthInput = document.createElement('input');
        bounceWidthInput.type = 'number';
        bounceWidthInput.min = '0.5';
        bounceWidthInput.max = '8';
        bounceWidthInput.step = '0.5';
        bounceWidthInput.className = 'field w-full';
        bounceWidthInput.addEventListener('change', (e) => {
            const style = getActiveStyle();
            if (!style) return;
            const value = parseFloat(e.target.value) || 1;
            style.bounceWidth = Math.max(0.5, Math.min(8, value));
            e.target.value = style.bounceWidth;
            e.target.blur();
        });
        widthRow.appendChild(widthLabel);
        widthRow.appendChild(bounceWidthInput);

        const dashRow = document.createElement('div');
        dashRow.className = 'mb-4';
        const dashLabel = document.createElement('label');
        dashLabel.className = 'block text-sm text-gray-500 mb-1';
        dashLabel.textContent = 'Dash Style';
        bounceDashSelect = document.createElement('select');
        bounceDashSelect.className = 'select w-full';
        DASH_OPTIONS.forEach(opt => {
            const option = document.createElement('option');
            option.value = opt.value;
            option.textContent = opt.label;
            bounceDashSelect.appendChild(option);
        });
        bounceDashSelect.addEventListener('change', (e) => {
            const style = getActiveStyle();
            if (style) style.bounceDash = e.target.value;
            e.target.blur();
        });
        dashRow.appendChild(dashLabel);
        dashRow.appendChild(bounceDashSelect);

        bounceContainer.appendChild(divider);
        bounceContainer.appendChild(sectionLabel);
        bounceContainer.appendChild(colorRow);
        bounceContainer.appendChild(widthRow);
        bounceContainer.appendChild(dashRow);

        return {
            elements: [bounceContainer],
            onShow(metadata, style) {
                const hasBounce = metadata.bounceUpperY1 != null || metadata.bounceLowerY1 != null || metadata.bounceUpperOffset != null || !!bandsOf(metadata);
                bounceContainer.style.display = hasBounce ? '' : 'none';
                if (hasBounce) {
                    bounceColorInput.value = style.bounceColor;
                    bounceWidthInput.value = style.bounceWidth;
                    bounceDashSelect.value = style.bounceDash;
                }
            }
        };
    }

    return build;
}

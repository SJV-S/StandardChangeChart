import { chartFromRecord } from './storage/chartStorage.js';
import { putOwnChart } from './storage/newCharts.js';
import { renderChartSvg } from './engine/snapshot.js';
import { chartUrl, currentGalleryId } from './util/pages.js';
import { api } from '../Server/client-api.js';
import { initServerSync, getActiveIdentity } from '../Server/init.js';

const PHONE_SIDE_PX = 600;
const UNPUBLISHED = 'This gallery isn\'t published anymore.';
const SAVED_SHOWN_MS = 6000;
const isPhone = matchMedia('(pointer: coarse) and (hover: none)').matches && Math.min(screen.width, screen.height) < PHONE_SIDE_PX;
const galleryId = currentGalleryId();
const $ = id => document.getElementById(id);

/** @type {{chart: string, name: string, labels: string[]}[]} */
let charts = [];
let names = [];
let current = 0;
let label = '';
let active = null;
const pictures = new Map();
const records = new Map();

function showMessage(text, { copyLink = false } = {}) {
    $('gallery-message-text').textContent = text;
    $('gallery-copy-link').classList.toggle('hidden', !copyLink);
    $('gallery-message').classList.remove('hidden');
}

/** @param {string} chartId @returns {Promise<object>} */
function recordOf(chartId) {
    if (!records.has(chartId)) {
        records.set(chartId, api(`/api/galleries/${galleryId}/charts/${chartId}`, { isAsked: true }).then(response => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.json();
        }).catch((err) => {
            records.delete(chartId);
            throw err;
        }));
    }
    return records.get(chartId);
}

let drawing = Promise.resolve();

/** One chart at a time: each drawing uses an engine of its own. @param {string} chartId @returns {Promise<string>} a data URL */
function pictureOf(chartId) {
    if (!pictures.has(chartId)) {
        const picture = drawing.then(async () => {
            const svg = renderChartSvg(await chartFromRecord(await recordOf(chartId)), { whole: true });
            return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        });
        drawing = picture.catch(() => { pictures.delete(chartId); });
        pictures.set(chartId, picture);
    }
    return pictures.get(chartId);
}

/** @param {HTMLImageElement} img @param {string} chartId */
function fill(img, chartId) {
    if (img.dataset.filled) return;
    img.dataset.filled = '1';
    pictureOf(chartId).then(url => { img.src = url; }).catch(err => {
        delete img.dataset.filled;
        console.warn('[Gallery] Chart not drawn:', chartId, err);
        img.alt = 'This chart could not be shown.';
    });
}

const shown = () => charts.map((_, i) => i).filter(i => !label || charts[i].labels.includes(label));

function build() {
    const thumbs = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (entry.isIntersecting) fill(entry.target.querySelector('img'), entry.target.dataset.chart);
        }
    }, { root: $('gallery-strip'), rootMargin: '200px' });

    charts.forEach((chart, i) => {
        const slide = document.createElement('div');
        slide.className = 'gallery-slide shrink-0 w-full h-full flex items-center justify-center';
        const img = document.createElement('img');
        img.alt = chart.name;
        slide.appendChild(img);
        $('gallery-track').appendChild(slide);

        const thumb = document.createElement('button');
        thumb.type = 'button';
        thumb.dataset.chart = chart.chart;
        thumb.className = 'gallery-thumb shrink-0 w-40 lg:w-full p-0 rounded-[10px] border-[3px] border-gray-200 bg-white overflow-hidden text-left opacity-75 hover:opacity-100 aria-[current=true]:border-brand aria-[current=true]:opacity-100 transition-opacity';
        const pic = document.createElement('div');
        pic.className = 'h-20 lg:h-[150px] p-1.5';
        pic.appendChild(document.createElement('img'));
        const caption = document.createElement('span');
        caption.className = 'block px-2.5 pt-1 pb-2 text-[13px] font-semibold truncate';
        caption.textContent = chart.name;
        thumb.append(pic, caption);
        thumb.addEventListener('click', () => go(i));
        $('gallery-strip').appendChild(thumb);
        thumbs.observe(thumb);
    });

    names = [...new Set(charts.flatMap(chart => chart.labels))].sort((a, b) => a.localeCompare(b));
    for (const name of ['', ...names]) {
        const option = document.createElement('button');
        option.type = 'button';
        option.dataset.label = name;
        option.title = name;
        option.tabIndex = -1;
        option.setAttribute('role', 'option');
        option.className = 'w-full h-9 px-3 flex items-center gap-2 rounded-md text-left text-[15px] text-gray-800 aria-selected:font-bold aria-selected:text-brand-hover [&.active]:bg-brand-light';
        const text = document.createElement('span');
        text.className = 'flex-1 min-w-0 truncate';
        text.textContent = name || 'All charts';
        const count = document.createElement('span');
        count.className = 'font-normal text-gray-500';
        count.textContent = name ? charts.filter(chart => chart.labels.includes(name)).length : charts.length;
        option.append(text, count);
        option.addEventListener('click', () => { pick(name); openLabels(false); });
        option.addEventListener('mousemove', () => mark(option));
        $('gallery-labels').appendChild(option);
    }
    $('gallery-picker').classList.toggle('hidden', !names.length);
}

/** @param {number} index @param {boolean} [smooth] */
function go(index, smooth = true) {
    current = index;
    const list = shown();
    const at = list.indexOf(current);
    $('gallery-track').style.transform = `translateX(${-at * 100}%)`;
    $('gallery-title').textContent = charts[current].name;
    $('gallery-count').textContent = `Chart ${at + 1} of ${list.length}`;
    for (const arrow of [$('gallery-prev'), $('gallery-next')]) arrow.classList.toggle('hidden', list.length < 2);
    [...$('gallery-strip').children].forEach((thumb, i) => thumb.setAttribute('aria-current', i === current));
    $('gallery-strip').children[current].scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'instant' });
    for (const near of [at, at + 1, at - 1].map(i => list[(i + list.length) % list.length])) fill($('gallery-track').children[near].querySelector('img'), charts[near].chart);
    $('gallery-saved').classList.add('hidden');
    const place = new URLSearchParams({ ...(label && { label }), chart: String(current + 1) });
    history.replaceState(null, '', `#${place}`);
}

/** @param {number} by */
function step(by) {
    const list = shown();
    go(list[(list.indexOf(current) + by + list.length) % list.length]);
}

/** @param {string} name @param {number} [chart] */
function pick(name, chart = current) {
    label = name;
    const list = shown();
    for (const option of $('gallery-labels').children) option.setAttribute('aria-selected', option.dataset.label === label);
    $('gallery-chosen').textContent = label || 'All charts';
    $('gallery-chosen-count').textContent = list.length;
    charts.forEach((_, i) => {
        const hidden = !list.includes(i);
        $('gallery-track').children[i].classList.toggle('hidden', hidden);
        $('gallery-strip').children[i].classList.toggle('hidden', hidden);
    });
    const track = $('gallery-track');
    track.style.transition = 'none';
    go(list.includes(chart) ? chart : list[0], false);
    void track.offsetWidth;
    track.style.transition = '';
}

/** @param {HTMLElement|null|undefined} option */
function mark(option) {
    active?.classList.remove('active');
    active = option ?? null;
    active?.classList.add('active');
}

function narrow() {
    const text = $('gallery-label-search').value.trim().toLowerCase();
    const options = [...$('gallery-labels').children];
    for (const option of options) option.classList.toggle('hidden', !!text && !option.dataset.label.toLowerCase().includes(text));
    const left = options.filter(option => !option.classList.contains('hidden'));
    $('gallery-no-label').classList.toggle('hidden', left.length > 0);
    mark(text ? left[0] : left.find(option => option.dataset.label === label));
    active?.scrollIntoView({ block: 'nearest' });
}

/** @param {boolean} open */
function openLabels(open) {
    $('gallery-labels-panel').classList.toggle('hidden', !open);
    $('gallery-strip').classList.toggle('hidden', open);
    $('gallery-picker').setAttribute('aria-expanded', open);
    if (open) {
        $('gallery-label-search').value = '';
        narrow();
        $('gallery-label-search').focus();
    } else {
        $('gallery-picker').focus();
        $('gallery-strip').children[current].scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
}

function openPlace() {
    const place = new URLSearchParams(location.hash.slice(1));
    const chart = Number(place.get('chart')) - 1;
    pick(names.includes(place.get('label')) ? place.get('label') : '', charts[chart] ? chart : 0);
}

let savedTimer;

async function copyToMyCharts(button) {
    if (button.disabled) return;
    button.disabled = true;
    const chart = charts[current];
    try {
        await initServerSync();
        const id = await putOwnChart(await recordOf(chart.chart), getActiveIdentity());
        $('gallery-saved-text').textContent = `“${chart.name}” is now in your own charts.`;
        $('gallery-saved-open').href = chartUrl(id);
    } catch (err) {
        console.error('[Gallery] Copy failed:', err);
        $('gallery-saved-text').textContent = 'The chart couldn\'t be copied. Try again.';
        $('gallery-saved-open').removeAttribute('href');
    } finally {
        button.disabled = false;
    }
    $('gallery-saved-open').classList.toggle('hidden', !$('gallery-saved-open').href);
    $('gallery-saved').classList.remove('hidden');
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => $('gallery-saved').classList.add('hidden'), SAVED_SHOWN_MS);
}

function listen() {
    $('gallery-prev').addEventListener('click', () => step(-1));
    $('gallery-next').addEventListener('click', () => step(1));
    $('gallery-copy').addEventListener('click', event => copyToMyCharts(event.currentTarget));
    $('gallery-picker').addEventListener('click', () => openLabels($('gallery-labels-panel').classList.contains('hidden')));
    $('gallery-label-search').addEventListener('input', narrow);
    $('gallery-labels-panel').addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Escape') openLabels(false);
        if (event.key === 'Enter' && active) {
            event.preventDefault();
            active.click();
        }
        const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
        if (!by) return;
        event.preventDefault();
        const left = [...$('gallery-labels').children].filter(option => !option.classList.contains('hidden'));
        if (!left.length) return;
        mark(left[Math.min(Math.max(left.indexOf(active) + by, 0), left.length - 1)]);
        active.scrollIntoView({ block: 'nearest' });
    });
    document.addEventListener('keydown', event => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest?.('input')) return;
        const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
        if (!by) return;
        event.preventDefault();
        step(by);
    });
    window.addEventListener('hashchange', openPlace);
}

async function start() {
    if (isPhone) {
        showMessage('Open this link on a computer to see the charts.', { copyLink: true });
        $('gallery-copy-link').addEventListener('click', async ({ currentTarget }) => {
            await navigator.clipboard.writeText(location.href).catch(() => {});
            currentTarget.textContent = 'Copied';
        });
        return;
    }
    if (!galleryId) {
        showMessage(UNPUBLISHED);
        return;
    }
    let response;
    try {
        response = await api(`/api/galleries/${galleryId}/charts`, { isAsked: true });
    } catch {
        showMessage('No connection. The gallery can\'t be shown.');
        return;
    }
    if (!response.ok) {
        showMessage(response.status === 404 ? UNPUBLISHED : 'The gallery can\'t be shown right now. Try again later.');
        return;
    }
    charts = (await response.json()).charts;
    if (!charts.length) {
        showMessage('This gallery has no charts.');
        return;
    }
    await document.fonts.ready;
    $('gallery').classList.remove('hidden');
    build();
    listen();
    openPlace();
}

start();

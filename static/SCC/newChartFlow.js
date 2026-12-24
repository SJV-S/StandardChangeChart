
import { initStorage, createChart } from '/static/SCC/storage/chartStorage.js';
import { importChartFromJson, NOT_A_CHART } from '/static/SCC/import/chartImport.js';
import { initServerSync, getActiveIdentity } from '/static/Server/init.js';
import { initIcons } from '/static/SCC/ui/initIcons.js';
import { openFilePicker } from '/static/SCC/util/filePicker.js';
import { homeUrl, chartUrl, newChartLabel } from '/static/SCC/util/pages.js';
import { changeLabels, cleanLabel, withLabel } from '/static/SCC/storage/labelStorage.js';

await initStorage();
await initServerSync();
initIcons();

const nameInput = document.getElementById('chart-name');
const nameError = document.getElementById('name-error');
const buttons = document.querySelectorAll('.chart-btn');
const chartOptions = document.getElementById('chart-options');

const label = cleanLabel(newChartLabel());
document.getElementById('new-chart-label').classList.toggle('hidden', !label);
document.getElementById('new-chart-label-name').textContent = label;

let optionsUnlocked = false;
let debounceTimer = null;

function unlockOptions() {
    if (optionsUnlocked) return;
    optionsUnlocked = true;
    chartOptions.classList.remove('hidden');
    nameError.classList.add('hidden');
}

function onNameInput() {
    if (optionsUnlocked) return;
    clearTimeout(debounceTimer);
    if (nameInput.value.trim()) {
        debounceTimer = setTimeout(unlockOptions, 350);
    }
}

const modeRadios = document.querySelectorAll('input[name="chart-mode"]');

function updateMinuteOnlyButtons() {
    const isCount = document.querySelector('input[name="chart-mode"]:checked').value === 'count';
    document.querySelectorAll('[data-minute-only]').forEach(btn => {
        btn.style.display = isCount ? 'none' : '';
    });
}

modeRadios.forEach(r => r.addEventListener('change', updateMinuteOnlyButtons));
updateMinuteOnlyButtons();

nameInput.addEventListener('input', onNameInput);
onNameInput();

// Handle chart creation
buttons.forEach(btn => {
    btn.addEventListener('click', async () => {
        const name = nameInput.value.trim();
        if (!name) {
            nameError.classList.remove('hidden');
            nameInput.focus();
            return;
        }

        const chartType = btn.dataset.type;
        const minuteChart = document.querySelector('input[name="chart-mode"]:checked').value === 'minute';

        const id = await createChart(name, chartType, minuteChart, label ? [label] : []);
        if (id) {
            window.location.href = chartUrl(id);
        }
    });
});

document.getElementById('import-chart-btn').addEventListener('click', async () => {
    const file = await openFilePicker(
        'filePathChartImport',
        [{ description: 'SCC Chart JSON', accept: { 'application/json': ['.json'] } }],
        '.json'
    );
    if (!file) return;

    const status = document.getElementById('import-status');

    try {
        const text = await file.text();

        let json;
        try {
            json = JSON.parse(text);
        } catch (parseErr) {
            console.warn('[Import] Not JSON:', parseErr);
            status.textContent = NOT_A_CHART;
            status.className = 'mt-2 text-sm text-center text-red-600';
            status.classList.remove('hidden');
            return;
        }

        const result = await importChartFromJson(json, file.name, getActiveIdentity());
        if (!result.success) {
            status.textContent = result.error;
            status.className = 'mt-2 text-sm text-center text-red-600';
            status.classList.remove('hidden');
            return;
        }

        if (label) await changeLabels([result.chartId], labels => withLabel(labels, label), getActiveIdentity());

        let message = `Imported "${result.chartName}"`;
        if (result.warnings.length > 0) {
            message += ` (${result.warnings.length} feature(s) not supported)`;
        }
        status.textContent = message + ' — redirecting...';
        status.className = 'mt-2 text-sm text-center text-gray-600';
        status.classList.remove('hidden');

        setTimeout(() => { window.location.href = homeUrl(); }, 1000);
    } catch (err) {
        console.error('Import error:', err);
        status.textContent = 'The chart couldn\'t be imported.';
        status.className = 'mt-2 text-sm text-center text-red-600';
        status.classList.remove('hidden');
    }
});

nameInput.focus();

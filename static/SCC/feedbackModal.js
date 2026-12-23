import { getActiveIdentity } from '/static/Server/init.js';
import { askToUseServer } from '/static/SCC/ui/serverDialog.js';
import { api } from '/static/Server/client-api.js';

const modal = document.getElementById('feedback-modal');
const openBtn = document.getElementById('feedback-btn');
const closeBtn = document.getElementById('feedback-close-btn');
const submitBtn = document.getElementById('feedback-submit-btn');
const addRowBtn = document.getElementById('feedback-add-row-btn');
const tbody = document.getElementById('feedback-table-body');
const statusEl = document.getElementById('feedback-status');

async function openModal() {
    if (!await askToUseServer('feedback')) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeModal() {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

function makeRow() {
    const row = document.createElement('tr');
    row.innerHTML = `
        <td class="border border-gray-200 p-1"><textarea class="w-full px-2 py-1 text-sm text-gray-700 border-0 outline-none" rows="3" style="resize: none;"></textarea></td>
        <td class="border border-gray-200 p-1"><textarea class="w-full px-2 py-1 text-sm text-gray-700 border-0 outline-none" rows="3" style="resize: none;"></textarea></td>
        <td class="border border-gray-200 p-1"><textarea class="w-full px-2 py-1 text-sm text-gray-700 border-0 outline-none" rows="3" style="resize: none;"></textarea></td>
    `;
    return row;
}

function getRows() {
    return Array.from(tbody.querySelectorAll('tr')).map(row => {
        const [tried, experienced, suggestion] = Array.from(row.querySelectorAll('textarea')).map(t => t.value.trim());
        return { tried, experienced, suggestion };
    }).filter(r => r.tried || r.experienced || r.suggestion);
}

function setStatus(msg, isError = false) {
    statusEl.textContent = msg;
    statusEl.className = `text-sm ${isError ? 'text-red-600' : 'text-gray-600'}`;
}

openBtn.addEventListener('click', openModal);
closeBtn.addEventListener('click', closeModal);
document.getElementById('feedback-x-btn').addEventListener('click', closeModal);
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

addRowBtn.addEventListener('click', () => {
    const row = makeRow();
    tbody.appendChild(row);
    row.querySelector('textarea').focus();
});

submitBtn.addEventListener('click', async () => {
    const rows = getRows();
    if (!rows.length) {
        setStatus('Please fill in at least one row.', true);
        return;
    }

    const identity = getActiveIdentity();
    if (!identity) {
        setStatus('Identity not ready — please try again.', true);
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    setStatus('');

    try {
        const res = await api('/api/feedback', {
            method: 'POST',
            identity,
            body: { user_id: identity.userId, rows },
        });

        if (res.ok) {
            setStatus('Thank you — feedback received.');
            tbody.innerHTML = '';
            tbody.appendChild(makeRow());
        } else if (res.status === 400) {
            setStatus((await res.json()).error, true);
        } else if (res.status === 403) {
            setStatus('Feedback is only available to registered users.', true);
        } else if (res.status === 429) {
            setStatus('Too many submissions — please try again later.', true);
        } else {
            setStatus('Something went wrong. Please try again.', true);
        }
    } catch {
        setStatus('Could not reach the server.', true);
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit';
    }
});

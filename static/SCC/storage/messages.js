export const MAX_MESSAGES = 100;
export const MAX_MESSAGE_LENGTH = 500;

/**
 * A message people on a shared chart write to each other. It is one of the chart's `notes`; those by anything other than an account
 * aren't messages.
 * @typedef {{id: number|string, text: string, author: string, timestamp: number, edited?: number}} Message
 */

/** @param {object} note @returns {boolean} */
export const isMessage = note => typeof note?.author === 'string' && /^[0-9a-f]{64}$/.test(note.author);

const inOrder = (a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0) || (Number(a.id) || 0) - (Number(b.id) || 0);

/** @param {object[]|undefined} notes @returns {Message[]} oldest first */
export const messagesIn = notes => (Array.isArray(notes) ? notes : []).filter(isMessage).sort(inOrder);

/** @param {object[]|undefined} notes @returns {object[]} */
export const withoutMessages = notes => (Array.isArray(notes) ? notes : []).filter(note => !isMessage(note));

const cleanText = text => text.trim().slice(0, MAX_MESSAGE_LENGTH);

/**
 * Add a message, and forget the oldest ones over the limit.
 * @param {object} chart
 * @param {string} text
 * @param {string} author the writer's public key
 * @returns {Message|null} null without any text
 */
export function addMessage(chart, text, author) {
    const cleaned = cleanText(text);
    if (!cleaned) return null;
    const now = Date.now();
    const message = { id: now * 1000 + Math.floor(Math.random() * 1000), text: cleaned, author, timestamp: Math.floor(now / 1000) };
    const others = messagesIn(chart.notes);
    const forgotten = new Set(others.slice(0, Math.max(0, others.length + 1 - MAX_MESSAGES)));
    chart.notes = [...(chart.notes ?? []).filter(note => !forgotten.has(note)), message];
    return message;
}

const ownIndex = (chart, id, author) => (chart.notes ?? []).findIndex(note => isMessage(note) && String(note.id) === String(id) && note.author === author);

/** @param {object} chart @param {number|string} id @param {string} text @param {string} author @returns {boolean} whether it changed */
export function editMessage(chart, id, text, author) {
    const index = ownIndex(chart, id, author);
    const cleaned = cleanText(text);
    if (index < 0 || !cleaned || chart.notes[index].text === cleaned) return false;
    chart.notes[index] = { ...chart.notes[index], text: cleaned, edited: Math.floor(Date.now() / 1000) };
    return true;
}

/** @param {object} chart @param {number|string} id @param {string} author @returns {boolean} whether it was there */
export function deleteMessage(chart, id, author) {
    const index = ownIndex(chart, id, author);
    if (index < 0) return false;
    chart.notes.splice(index, 1);
    return true;
}

/**
 * @param {object[]|undefined} notes
 * @param {object|null|undefined} record the chart's, which has the messages seen on this device in `messagesSeen`
 * @param {string|null} me
 * @returns {Message[]} what others wrote that wasn't shown here yet
 */
export function newMessages(notes, record, me) {
    const own = new Set([me, record?.identityKey, ...(record?.alsoOf ?? [])]);
    const seen = new Set(record?.messagesSeen ?? []);
    return messagesIn(notes).filter(({ id, author }) => !own.has(author) && !seen.has(String(id)));
}

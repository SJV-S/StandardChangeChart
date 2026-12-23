import test from 'node:test';
import assert from 'node:assert/strict';
import { takesTypedText } from './dom.js';

test('only elements that take typed text keep the keyboard shortcuts away', () => {
    const input = type => ({ tagName: 'INPUT', type });
    for (const type of ['text', 'search', 'number', 'date', 'time', 'email', 'url', 'password']) assert.equal(takesTypedText(input(type)), true, type);
    for (const type of ['range', 'checkbox', 'radio', 'color', 'file', 'button', 'submit', 'reset', 'image']) assert.equal(takesTypedText(input(type)), false, type);
    for (const tagName of ['TEXTAREA', 'SELECT']) assert.equal(takesTypedText({ tagName }), true, tagName);
    assert.equal(takesTypedText({ tagName: 'DIV', isContentEditable: true }), true);
    for (const tagName of ['BODY', 'BUTTON', 'svg', undefined]) assert.equal(takesTypedText({ tagName, isContentEditable: false }), false, tagName);
});

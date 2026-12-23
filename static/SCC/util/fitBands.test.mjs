import test from 'node:test';
import assert from 'node:assert/strict';
import { quantileFit, fitBands, firstCrossing, formatCelerationLabel, formatDoublingTimeLabel, BAND_SHAPES } from './fit_lines.js';

const straight = { isPowerLaw: false, originUtc: 0 };

function checkLoss(x, y, q, line) {
    return y.reduce((sum, yi, i) => {
        const u = yi - (line.slope * x[i] + line.intercept);
        return sum + (u >= 0 ? q * u : (q - 1) * u);
    }, 0);
}

test('a quantile fit finds the line with the least check loss, as the best line through two points does', () => {
    const x = Array.from({ length: 40 }, (_, i) => i);
    const y = x.map(i => 0.02 * i + Math.sin(i * 1.7) * (1 + i / 20));
    for (const q of [0.1, 0.5, 0.9]) {
        let best = Infinity;
        for (let i = 0; i < x.length; i++) for (let j = i + 1; j < x.length; j++) {
            const slope = (y[j] - y[i]) / (x[j] - x[i]);
            best = Math.min(best, checkLoss(x, y, q, { slope, intercept: y[i] - slope * x[i] }));
        }
        assert.ok(checkLoss(x, y, q, quantileFit(x, y, q)) <= best + 1e-9);
    }
});

test('fixed bands keep the trend slope; fitted ones can narrow, and their crossing is found', () => {
    const x = Array.from({ length: 60 }, (_, i) => i);
    const y = x.map(i => 0.01 * i + (i % 2 ? 1 : -1) * (1 - i / 80));
    const trend = { slope: 0.01, intercept: 0 };
    const fixed = fitBands({}, x, y, trend, [[10, 90]], BAND_SHAPES.FIXED, straight);
    assert.equal(fixed[0].lowerFit.slope, 0.01);
    assert.equal(fixed[0].upperFit.slope, 0.01);
    const fitted = fitBands({}, x, y, trend, [[10, 90], [0, 100]], BAND_SHAPES.FITTED, straight);
    assert.deepEqual(fitted.map(band => [band.lower, band.upper]), [[10, 90], [1, 99]]);
    assert.ok(fitted[0].upperFit.slope < fitted[0].lowerFit.slope);
    const crossing = firstCrossing({}, [fitted[0].lowerFit, fitted[0].upperFit], 59, 400, straight);
    const meet = (fitted[0].upperFit.intercept - fitted[0].lowerFit.intercept) / (fitted[0].lowerFit.slope - fitted[0].upperFit.slope);
    assert.ok(crossing >= meet - 1 && crossing <= meet + 1);
    assert.equal(firstCrossing({}, [trend, fixed[0].upperFit], 59, 400, straight), null);
});

test('a rate is labelled by its rounded value, and a doubling time on a Weekly chart is in real weeks', () => {
    assert.equal(formatCelerationLabel(-1e-17, 7), '×1.00');
    assert.equal(formatCelerationLabel(-0.0002, 7), '×1.00');
    assert.equal(formatCelerationLabel(-0.01, 7), '÷1.17');
    assert.equal(formatDoublingTimeLabel(-1e-17, 7, 'day'), 'no change');
    assert.equal(formatDoublingTimeLabel(0, 7, 'day'), 'no change');
    assert.equal(formatDoublingTimeLabel(Math.log10(2) / 14, 7, 'day'), '14.0 days to ×2');
    const columnsPerWeek = 60 / (365.25 / 7);
    for (const weeks of [4, 10, 26]) {
        assert.equal(formatDoublingTimeLabel(-Math.log10(2) / (weeks * columnsPerWeek), 5, 'week'), `${weeks}.0 weeks to ÷2`);
    }
});

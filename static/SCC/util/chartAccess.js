import { chartState } from '../chartState.js';
import { isEmbedMode } from '../embed/embedState.js';
import { getActiveIdentity } from '../../Server/init.js';
import { mayEditChart } from '../../Server/syncClient.js';

/** @returns {boolean} whether whoever has this page open may change its chart */
export const mayEditOpenChart = () => isEmbedMode() || mayEditChart(chartState, getActiveIdentity());

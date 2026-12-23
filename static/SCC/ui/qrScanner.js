const LOOK_EVERY_MS = 120;
const FORMAT = 'qr_code';

/** The phone's own reader where its browser has one, as on Android. */
async function readerClass() {
    const own = globalThis.BarcodeDetector;
    if (own && (await own.getSupportedFormats().catch(() => [])).includes(FORMAT)) return own;
    return (await import('/static/lib/qr-0.7.2.js')).BarcodeDetector;
}

/**
 * @param {HTMLVideoElement} video
 * @param {(text: string) => void} onCode
 * @returns {{stop: () => void, started: Promise<void>}} `started` fails when there is no camera or it may not be used
 */
export function startScanner(video, onCode) {
    let running = true;
    let stream = null;
    const stop = () => {
        running = false;
        for (const track of stream?.getTracks() ?? []) track.stop();
    };
    const started = (async () => {
        const reader = new (await readerClass())({ formats: [FORMAT] });
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
        if (!running) return stop();
        video.srcObject = stream;
        await video.play();
        while (running) {
            const [code] = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? await reader.detect(video).catch(() => []) : [];
            if (running && code) onCode(code.rawValue);
            await new Promise(resolve => setTimeout(resolve, LOOK_EVERY_MS));
        }
    })();
    return { stop, started };
}

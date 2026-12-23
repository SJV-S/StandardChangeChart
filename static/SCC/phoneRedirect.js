// A plain script in the head, so that on a phone the computer's page never shows first.
// Links with a query, and those to a chart or team, are only known to the computer's pages.
const PHONE_SIDE_PX = 600;
const isPhone = matchMedia('(pointer: coarse) and (hover: none)').matches && Math.min(screen.width, screen.height) < PHONE_SIDE_PX;

if (isPhone && location.protocol.startsWith('http') && !location.search && !location.pathname.startsWith('/join/')) {
    window.stop();
    location.replace(`/phone${location.hash ? `#from=${encodeURIComponent(location.pathname + location.hash)}` : ''}`);
}

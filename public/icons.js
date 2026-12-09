'use strict';
// Single-weight, monochrome inline icons. Keys and paths are local design assets.
const pulseGlyph = (() => {
  const paths = {
    pulse:'M2 12h4l2.5-7 4.5 15 3-11 2 3h4',
    home:'M3 10 12 3l9 7v10H3z M9 20v-6h6v6',
    chats:'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8l-6 4v-4H4a2 2 0 0 1-2-2V7a3 3 0 0 1 3-3z M7 9h10 M7 13h6',
    notifications:'M5 16h14l-2-3V9a5 5 0 0 0-10 0v4z M10 20h4',
    groups:'M3 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2 M9 3a3.5 3.5 0 1 0 .1 0 M16 4a3.5 3.5 0 0 1 0 7 M17 14a5 5 0 0 1 4 5',
    profile:'M12 3a4 4 0 1 0 .1 0 M4 21v-2a7 7 0 0 1 7-6h2a7 7 0 0 1 7 6v2z',
    feed:'M3 4h7l2 2 2-2h7v15h-7l-2 2-2-2H3z M12 6v14',
    assistant:'m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
    search:'M10.2 3.5a6.7 6.7 0 1 0 .1 0 M15.3 15.4l5.1 5.1',
    sun:'M12 7.5a4.5 4.5 0 1 0 .1 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5',
    moon:'M19.5 15.5A8.5 8.5 0 0 1 8.5 4.4a8.7 8.7 0 1 0 11 11.1z',
    settings:'M3 6h8m5 0h5 M3 12h2m5 0h11 M3 18h11m5 0h2 M11 4h5v4h-5z M5 10h5v4H5z M14 16h5v4h-5z',
    sound:'M3 9h4l5-5v16l-5-5H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
    silent:'M3 9h4l5-5v16l-5-5H3z M16 9l6 6 M22 9l-6 6',
    mic:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M8 22h8',
    phone:'m7 3 3 5-2.5 2.5a13 13 0 0 0 6 6l2.5-2.5 5 3c0 3-2 5-5 4C9 19 4 14 2.5 7 2 4 4 2.5 7 3z',
    video:'M3 6h12v12H3z M15 10l6-4v12l-6-4z',
    send:'M4 12h15 M13 5l7 7-7 7', plus:'M12 4v16 M4 12h16', close:'m6 6 12 12 M18 6 6 18',
    save:'M6 3h12v18l-6-4-6 4z', heart:'M12 20 4.5 13A5.2 5.2 0 0 1 12 5.8 5.2 5.2 0 0 1 19.5 13z',
    image:'M3 3h18v18H3z M4 18l5-5 3 3 4-6 5 7 M8 7h.1', lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3'
  };
  return name => `<svg class="glyph" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[name] || paths.pulse}"/></svg>`;
})();

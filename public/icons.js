const paths = {
  logo:'<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.8-3.5a7.5 7.5 0 1 1 13.2-4Z"/><path d="M9 10h6m-6 4h4"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.1 1.1-1.6 2.8-1.6-.4a8 8 0 0 1-2 1.1l-.5 1.6h-3.3l-.5-1.6a8 8 0 0 1-2-1.1l-1.6.4-1.6-2.8 1.1-1.1a8 8 0 0 1 0-2.3L5.9 11 7.5 8.2l1.6.4a8 8 0 0 1 2-1.1l.5-1.6h3.3l.5 1.6a8 8 0 0 1 2 1.1l1.6-.4 1.6 2.8-1.1 1.2a8 8 0 0 1 0 2.8Z" transform="translate(-1 -2)"/>',
  back:'<path d="m12 19-7-7 7-7M5 12h14"/>',
  paperclip:'<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/>',
  send:'<path d="m22 2-7 20-4-9-9-4 20-7ZM22 2 11 13"/>',
  smile:'<circle cx="12" cy="12" r="9"/><path d="M8 14a4 4 0 0 0 8 0M9 9h.01M15 9h.01"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  users:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2m1-15a3 3 0 0 1 0 6m5 9v-2a4 4 0 0 0-3-3.9"/>',
  channel:'<path d="m3 11 16-6v14L3 15v-4Zm4 5 2 5h3l-2-4m9-5h2"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  archive:'<path d="M4 9v11h16V9M3 4h18v5H3zM10 13h4"/>',
  check:'<path d="m5 12 4 4L19 6"/>',
  bookmark:'<path d="M6 4h12v17l-6-4-6 4V4Z"/>',
  poll:'<path d="M4 20h16M8 16v-4m4 4V5m4 11V9"/>',
  inbox:'<path d="M4 6h16l2 9v4H2v-4l2-9Zm-2 9h6l2 2h4l2-2h6"/>',
  arrow:'<path d="M5 12h14m-7-7 7 7-7 7"/>'
};
export function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
}

// Central SVG icon registry. One source of truth for the line-icons used across
// the UI (replacing scattered emoji like 📁/📄/✎/×). Each entry is the inner
// markup of a 24×24, currentColor, stroke-based icon — see Icon.svelte.
//
// Extensible by design (Phase 6.5): add a key here and it's available everywhere
// as <Icon name="…" />.

export const ICONS = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderPlus:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  file: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/>',
  filePlus:
    '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M11.5 11.5v5M9 14h5"/>',
  symlink:
    '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M9 17l5-5M14 16v-4h-4"/>',
  // The journal (ADR 0062) — a closed book with a bookmark ribbon: a logbook.
  book: '<path d="M5 19.5v-15A1.5 1.5 0 0 1 6.5 3H19v18H6.5A1.5 1.5 0 0 1 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 1 6.5 18H19"/><path d="M10 3v6l2-1.5L14 9V3"/>',
  // Server notes — a document with text lines.
  note: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8 12h8M8 16h5"/>',
  server:
    '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  // This machine — a laptop on a desk (forwarding diagram, ADR 0088).
  laptop: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2.5 19h19"/>',
  // Overflow («⋯») — row actions collapsed into the context menu.
  dots: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  code: '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/>',
  sync: '<path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>',
  braces:
    '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1"/><path d="M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  archive:
    '<path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  // Reveal/hide toggle for secret fields (PasswordInput, Phase 39.7) — the eye
  // struck through, so the two states read as one control in two positions.
  eyeOff:
    '<path d="M10.6 6.2A9.9 9.9 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3.1 4.1"/><path d="M6.6 6.8A18 18 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 4.6-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/>',
  // Attach session context to the AI chat — a paperclip.
  paperclip:
    '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  trash:
    '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  // Monitoring dashboard — a bar chart (opens the detailed metrics overlay).
  barChart:
    '<path d="M3 21h18"/><rect x="5" y="11" width="3" height="7" rx="0.5"/><rect x="10.5" y="7" width="3" height="11" rx="0.5"/><rect x="16" y="3" width="3" height="15" rx="0.5"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  // Custom window controls (frameless title bar on Windows/Linux): a single square
  // for "maximize", two offset squares for "restore" (the maximized state).
  windowMaximize: '<rect x="5" y="5" width="14" height="14" rx="1.5"/>',
  windowRestore:
    '<rect x="8" y="8" width="11" height="11" rx="1.5"/><path d="M8 5h9a2 2 0 0 1 2 2v9"/>',
  chevronLeft: '<path d="M15 18l-6-6 6-6"/>',
  chevronRight: '<path d="M9 18l6-6-6-6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5M11 18l-6-6 6-6"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  arrowsLeftRight: '<path d="M8 7l-4 5 4 5M16 7l4 5-4 5M4 12h16"/>',
  arrowsUpDown: '<path d="M7 8l5-4 5 4M7 16l5 4 5-4M12 4v16"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  chevronUp: '<path d="M6 15l6-6 6 6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h18M3 14h18M9 4v16"/>',
  // A temporal cell's picker — a calendar page (ADR 0090).
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  play: '<path d="M7 5v14l11-7z"/>',
  // Stop — a filled square (halts an in-flight AI request).
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  // Line wrap — a line that turns back under itself (the log view's switch).
  wrap: '<path d="M4 6h16M4 18h5"/><path d="M4 12h13a3 3 0 0 1 0 6h-4"/><path d="M15 16l-2 2 2 2"/>',
  chevronsLeft: '<path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/>',
  chevronsRight: '<path d="M13 17l5-5-5-5M6 17l5-5-5-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  upload: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  download: '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/>',
  settings:
    '<path d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.076.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.004.827c-.292.24-.437.613-.43.992a7.7 7.7 0 0 1 0 .255c-.007.378.138.75.43.991l1.005.828c.424.35.534.954.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.49l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.6 6.6 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.28c-.09.543-.56.941-1.11.941h-2.594c-.55 0-1.02-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.5 6.5 0 0 1-.22-.128c-.325-.195-.72-.256-1.076-.123l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.992a7 7 0 0 1 0-.255c.007-.378-.138-.75-.43-.991l-1.004-.828a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.49l1.216.455c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.645-.869l.213-1.281Z"/><path d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  check: '<path d="M5 13l4 4L19 7"/>',
  alert:
    '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',

  // Status-bar resource icons (centralised here as the single source of truth).
  cpu: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M10 2v3M14 2v3M10 19v3M14 19v3M2 10h3M2 14h3M19 10h3M19 14h3"/>',
  memory:
    '<rect x="2" y="7" width="20" height="9" rx="1"/><path d="M5 16v3M9 16v3M15 16v3M19 16v3"/><path d="M7 10v3M12 10v3M17 10v3"/>',
  disk: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="8" cy="12" r="2.4"/><path d="M15 9.5v5"/>',
  // Load average — a speedometer/gauge (arc + needle + pivot).
  gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-4"/><circle cx="12" cy="17" r="1"/>',
  // Uptime — power symbol (system has been up).
  power: '<path d="M12 4v8"/><path d="M7.5 7.5a7 7 0 1 0 9 0"/>',
  // Server time — a clock.
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  // Command history — a clock with a counter-clockwise recall arrow.
  history:
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 4v4h4"/><path d="M12 8v4l3 2"/>',
  // Swap — two opposing vertical arrows.
  swap: '<path d="M7 4v14M7 18l-3-3M7 18l3-3"/><path d="M17 20V6M17 6l-3 3M17 6l3 3"/>',
  // Disk I/O — drum/HDD with up/down arrows.
  diskIo:
    '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 13l2-2 2 2M10 11v5M16 11l-2 2-2-2M14 16v-5"/>',
  // Logged-in users — two people.
  users:
    '<circle cx="9" cy="8" r="3"/><path d="M3.5 20a5.5 5.5 0 0 1 11 0"/><path d="M16 5.5a3 3 0 0 1 0 5M20.5 20a5.5 5.5 0 0 0-4-5.3"/>',
  // IP address — globe with meridians.
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18z"/>',
  // Top process — activity pulse line.
  activity: '<path d="M3 12h4l3 8 4-16 3 8h4"/>',
  // TCP port probe — a radar sweep.
  radar:
    '<path d="M19.07 4.93A10 10 0 1 0 22 12"/><path d="M12 12l7-5"/><path d="M12 12a4 4 0 1 0 4 4"/><circle cx="12" cy="12" r="1"/>',
  // External IP — wireless arcs radiating from a point.
  wifi:
    '<path d="M5 12.55a11 11 0 0 1 14 0"/><path d="M8.5 16.1a6 6 0 0 1 7 0"/><path d="M12 20h.01"/>',
  // CPU temperature — thermometer.
  thermometer: '<path d="M10 13V5a2 2 0 1 1 4 0v8a4 4 0 1 1-4 0z"/><path d="M12 13.5V8"/>',
  // Network connections — a plug/link.
  plug: '<path d="M9 2v6M15 2v6"/><path d="M7 8h10v3a5 5 0 0 1-10 0z"/><path d="M12 16v6"/>',
  // Kernel — a terminal/console window.
  terminal:
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  // Synchronous multi-server input — a broadcast antenna radiating waves.
  broadcast:
    '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13"/>',
  // Keys mode of synchronous input (ADR 0064) — the keys themselves go to the group.
  keyboard:
    '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M10 14h4"/>',
  // Send the composed command to every target — a paper plane.
  send: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>',
  // Broadcast layout: tiled terminals.
  layoutGrid:
    '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  // Broadcast layout: one focused terminal + a roster list.
  layoutFocus:
    '<rect x="3" y="4" width="11" height="16" rx="1.5"/><path d="M17 6h4M17 10h4M17 14h4M17 18h4"/>',
  // Three workspace modes: one window outline, with a prompt, rails or open docks.
  panelsHidden:
    '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  panelsCollapsed:
    '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M6 4v13m12-13v13M3 17h18"/>',
  panelsExpanded:
    '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M8 4v10m8-10v10M3 14h18"/>',
  // Panes of the centre: a new one to the right / below.
  splitRight: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  splitDown: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
  // A tab moved out into a window of its own: a window with an arrow leaving it.
  popOut: '<path d="M11 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-5"/><path d="M14 4h6v6"/><path d="M20 4l-9 9"/>',
  // AI assistant — an "Ai" wordmark. Unlike the stroke line-icons, this entry is
  // fill-based text (mono, matching the terminal), so it overrides the svg's
  // stroke/fill on the <text> element itself. Scales with `size` via the viewBox.
  aiMark:
    '<text x="12" y="13" text-anchor="middle" dominant-baseline="central" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="17" font-weight="500" fill="currentColor" stroke="none">Ai</text>',

  // Drive rows of the Windows "This PC" level (Phase 39.1) — a 3.5" drive bay
  // with an activity LED; `disc` is the optical variant.
  hardDrive:
    '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M2.5 13.5h19"/><path d="M6 16.5h.01M9 16.5h.01"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>',
  // ── Server-category pictograms (picked per profile in the server form) ──
  database:
    '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6z"/>',
  // Lightbulb — marks the model's reasoning fold (Phase 40).
  bulb: '<path d="M9.5 18h5M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5.9 1.2 1 1.9v.2h5v-.2c.1-.7.4-1.4 1-1.9A6 6 0 0 0 12 3z"/>',
  // Scissors — the trimmed-history divider (Phase 40).
  scissors:
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8 7.5 20 18M20 6 8 16.5"/>',
  cloud: '<path d="M6.5 19a4.5 4.5 0 0 1-.9-8.9 6 6 0 0 1 11.6-1.1A4 4 0 0 1 17 19z"/>',
  container:
    '<rect x="3" y="9" width="4.5" height="4.5" rx="0.5"/><rect x="9.75" y="9" width="4.5" height="4.5" rx="0.5"/><rect x="16.5" y="9" width="4.5" height="4.5" rx="0.5"/><rect x="9.75" y="4.2" width="4.5" height="4.5" rx="0.5"/><path d="M2 15.5c2.4 1.9 6 2.9 10.5 2.9 3.6 0 5.8-1.6 6.8-3.2"/>',
  // Classic Kubernetes helm: a regular heptagon wheel, a central hub, and 7 evenly
  // spaced spokes from each vertex to the hub (geometry computed at r=9 about 12,12).
  kubernetes:
    '<path d="M12 3 19 6.4 20.8 14 15.9 20.1 8.1 20.1 3.2 14 5 6.4Z"/><circle cx="12" cy="12" r="2.1"/><path d="M12 3 12 9.9M19 6.4 13.6 10.7M20.8 14 13.9 12.5M15.9 20.1 12.9 13.9M8.1 20.1 11.1 13.9M3.2 14 10.1 12.5M5 6.4 10.4 10.7"/>',
  shield:
    '<path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  gateway:
    '<rect x="2.5" y="13" width="19" height="7" rx="1.5"/><path d="M6.5 16.5h.01M10.5 16.5h.01"/><path d="M12 13V6M9 8.5l3-3 3 3"/>',
  network:
    '<circle cx="12" cy="5" r="2"/><circle cx="5" cy="18" r="2"/><circle cx="19" cy="18" r="2"/><path d="M12 7v3M11.2 10.2 6 16M12.8 10.2 18 16"/>',
  loadBalancer:
    '<circle cx="4.5" cy="12" r="2"/><circle cx="19" cy="6.5" r="1.6"/><circle cx="19" cy="12" r="1.6"/><circle cx="19" cy="17.5" r="1.6"/><path d="M6.5 12h4M10.5 12l6.9-5M10.5 12h6.9M10.5 12l6.9 5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>',
  rocket:
    '<path d="M12 2c3 2.2 4.5 5.2 4.5 9.3L12 16l-4.5-4.7C7.5 7.2 9 4.2 12 2z"/><circle cx="12" cy="9" r="1.5"/><path d="M7.5 12.5 5 15l3.5.5M16.5 12.5 19 15l-3.5.5M10 18l2 3 2-3"/>',
  // Ship's helm / wheel (the Kubernetes metaphor) — used for the k8s Cluster view.
  ship:
    '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/><path d="M12 4v4M12 16v4M4 12h4M16 12h4M6.34 6.34l2.83 2.83M14.83 14.83l2.83 2.83M17.66 6.34l-2.83 2.83M9.17 14.83l-2.83 2.83"/>',

  // OS family marks for the status bar (line style, matching the icon set).
  osApple:
    '<path d="M16 13.5c0 2.5-1.8 4.8-3 4.8-.8 0-1.3-.4-2-.4s-1.2.4-2 .4c-1.2 0-3-2.3-3-4.8 0-2.8 1.8-4.5 3.6-4.5.9 0 1.4.4 1.4.4s.5-.4 1.4-.4c1.8 0 3.6 1.7 3.6 4.5z"/><path d="M12 8.5c0-1.5 1.1-2.8 2.6-3"/>',
  osLinux:
    '<path d="M9.5 5.5a2.5 2.5 0 0 1 5 0v3c0 1 .6 1.8 1.4 2.6 1.8 1.8 2.3 4.6 1.4 6.4-.7 1.4-2.3 1-2.7-.1-.4 1.1-1.9 1.1-2.6 1.1h-1c-.7 0-2.2 0-2.6-1.1-.4 1.1-2 1.5-2.7.1-.9-1.8-.4-4.6 1.4-6.4.8-.8 1.4-1.6 1.4-2.6z"/><path d="M11 7.5h.01M13 7.5h.01"/>',
  osWindows:
    '<rect x="3" y="3.5" width="7.5" height="7.5" rx="0.5"/><rect x="13.5" y="3.5" width="7.5" height="7.5" rx="0.5"/><rect x="3" y="13" width="7.5" height="7.5" rx="0.5"/><rect x="13.5" y="13" width="7.5" height="7.5" rx="0.5"/>',
  osBsd:
    '<path d="M6 7c-1-2.5.8-4.2 1.8-3.2M18 7c1-2.5-.8-4.2-1.8-3.2"/><circle cx="12" cy="13" r="7"/><path d="M9.5 12h.01M14.5 12h.01"/><path d="M9.5 16c1.6 1.3 3.4 1.3 5 0"/>',
  osUnknown:
    '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.4 2.4 0 0 1 4.6.9c0 1.6-2.2 1.9-2.2 3.4"/><path d="M12 17h.01"/>',
  // Git panel (Phase 29): branch, single commit on a line, and a merge.
  gitBranch:
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 2-6 5.5"/>',
  gitCommit:
    '<circle cx="12" cy="12" r="3.5"/><path d="M3 12h5.5M15.5 12H21"/>',
  gitMerge:
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="14" r="2.5"/><path d="M6 8.5v7M6 9c0 5 3.5 5 9.5 5"/>',
  // A favourite branch.
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
  // A git tag: the shape of a label, not of a branch.
  tag: '<path d="M3.5 11.5V4.5a1 1 0 0 1 1-1h7l9 9-8 8z"/><path d="M8 8h.01"/>',
  stash:
    '<path d="M4 8l8-4 8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/>',
  // A key (Lucide "key") — the SSH-key generator utility and its settings section.
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  // Hash/checksum utility — the "#" glyph (four crossing strokes).
  hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  // A pushpin — "keep this button on the top bar" (v1.16).
  pin: '<path d="M9 3h6l-1 6 3 4H7l3-4z"/><path d="M12 13v8"/>',
  // A field with its characters masked — the password generator. The padlock
  // stays with TLS, so the two stand apart when both are on the top bar.
  password: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>',
  // A job's place in a pipeline's run (ADR 0068): will start, waiting its turn,
  // running, done, left out, undecided, refused.
  circle: '<circle cx="12" cy="12" r="8"/>',
  circleDashed: '<circle cx="12" cy="12" r="8" stroke-dasharray="2.6 3.6"/>',
  loader: '<path d="M12 3a9 9 0 1 0 9 9"/>',
  circleCheck: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.5 2.5 4.5-5"/>',
  circleOff: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  // A job of a real run that failed (ADR 0069).
  circleX: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.5"/><path d="M12 17h.01"/>',
  octagon: '<path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z"/><path d="M12 8v4M12 16h.01"/>',
  // A pipeline's schema: one job above, two below it.
  hierarchy:
    '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/>',
  // A wrench (Feather "tool") — the "Utilities" settings group and panel.
  wrench:
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  // Scenarios (ADR 0071): a checklist — the panel; a script page — a recipe;
  // a gear with a play mark — an Ansible project; a cube — a Terraform one;
  // a package — a project in the list of the Scenarios panel.
  listCheck: '<path d="M3.5 5.5l1.5 1.5 2.5-2.5M3.5 11.5l1.5 1.5 2.5-2.5M3.5 17.5l1.5 1.5 2.5-2.5"/><path d="M11 6h9M11 12h9M11 18h9"/>',
  script:
    '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8 12l2 2-2 2M12 16h4"/>',
  gearPlay:
    '<path d="M12 3l1.4 2.3 2.6-.6.6 2.6L19 8.7l-1.3 2.3L19 13.3l-2.4 1.4-.6 2.6-2.6-.6L12 19l-1.4-2.3-2.6.6-.6-2.6L5 13.3 6.3 11 5 8.7l2.4-1.4.6-2.6 2.6.6z"/><path d="M10.5 9.2v3.6l3-1.8z"/>',
  cube: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  package:
    '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/><path d="m7.5 4.27 9 5.15"/>',
  // The file panel's view of a project, «as in an IDE» (ADR 0077): what a
  // folder is for and what language a file is in, in the same line style.
  folderCode: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M10 11l-2 2 2 2M14 11l2 2-2 2"/>',
  folderTest: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9.5 13.5l2 2 3.5-4"/>',
  folderOff: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9.5 10.5l5 5M14.5 10.5l-5 5"/>',
  folderVars:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M10 10.5c-1 0-1.2.6-1.2 1.2v.6c0 .5-.3.7-.8.7.5 0 .8.2.8.7v.6c0 .6.2 1.2 1.2 1.2M14 10.5c1 0 1.2.6 1.2 1.2v.6c0 .5.3.7.8.7-.5 0-.8.2-.8.7v.6c0 .6-.2 1.2-1.2 1.2"/>',
  // A project's manifest (Cargo.toml, package.json, Chart.yaml…): a sheet with a seal.
  manifest:
    '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 3h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8 12.5h8M8 16.5h5"/>',
  langPython:
    '<path d="M12 3c-3 0-4 1-4 3v2h4.5v1H6c-2 0-3 1.5-3 4s1 4 3 4h1.5v-2.5c0-1.7 1.3-3 3-3H15c1.4 0 2.5-1.1 2.5-2.5V6c0-2-1.5-3-5.5-3z"/><path d="M12 21c3 0 4-1 4-3v-2h-4.5v-1H18c2 0 3-1.5 3-4s-1-4-3-4h-1.5"/><path d="M10 5.5h.01M14 18.5h.01"/>',
  langRust: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 16V8h4.2a2.2 2.2 0 0 1 0 4.4H8.5M12.3 12.4 15.5 16"/>',
  langGo: '<path d="M2 9.5h4M1 12.5h5M2 15.5h4"/><path d="M19.5 8.5A6.5 6.5 0 1 0 20 14h-5.5"/>',
  langNode:
    '<path d="M12 2.5l8.5 4.9v9.2L12 21.5l-8.5-4.9V7.4z"/><path d="M9 9.5v5M15 9.5c-1.5-1-3.5-.3-3 1.2.4 1.2 3.2.9 3.1 2.6-.1 1.4-2.3 1.7-3.4.7"/>',
  helm: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.8"/><path d="M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5M5.3 5.3l2.5 2.5M16.2 16.2l2.5 2.5M5.3 18.7l2.5-2.5M16.2 7.8l2.5-2.5"/>',
  markdown: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 15V9l2.5 3L11 9v6M15.5 9v6M13.5 13l2 2 2-2"/>',
  unit: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  // The editor (ADR 0076): the miniature of the file, and formatting it.
  minimap: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16M17.5 8h1M17.5 11h1M17.5 14h1M6.5 8h5M6.5 11h6M6.5 14h4"/>',
  alignLeft: '<path d="M4 6h16M4 10h10M4 14h14M4 18h8"/>',
  redo: '<path d="M20 7v5h-5"/><path d="M20 12a8 8 0 1 0-2.3 5.7"/>',
} as const;

export type IconName = keyof typeof ICONS;

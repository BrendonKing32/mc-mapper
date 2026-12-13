import './style.css';
import { createChangelogSeen } from './changelog';
import { createFilterFavorites, matchesFilter } from './filterFavorites';
import { CHANGELOG } from './data/changelog';
import { PIN_COLORS, StorageError, createSeedStore, structureKey, type Pin, type PinColor, type SavedSeed } from './storage';
import { BIOMES, biomeName } from './data/biomes';
import { isStructureAvailable, structureConfidence, STRUCTURES } from './data/structures';
import { BEDROCK_APPROX_GENERATOR, currentVersionLabel, LATEST_GENERATOR, versionsFor, type Edition } from './data/versions';
import { MapView } from './map/map';
import { compareStructures, COMPARISON_RADIUS } from './map/compare';
import { DimensionViews } from './map/dimensionViews';
import { readSharedMapState, writeSharedMapState } from './map/share';
import { distance, parseMapCoordinate } from './map/utilities';
import { parseCoord, toNether, toOverworld } from './portal';
import { parseSeed, seedParts } from './seed';
import { createNotesDraft } from './notes-draft';
import { getSyncUser, signOut, startSyncPolling, SyncError, syncSeeds, withSyncLock, type Conflict, type SyncUser } from './sync';

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const status = document.getElementById('offlineStatus')!;
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((registration) => {
    const report = () => {
      if (registration.waiting && navigator.serviceWorker.controller) {
        status.textContent = 'An update is ready. Close all MC Mapper tabs to apply it.';
      } else if (registration.active) {
        status.textContent = 'Available offline.';
      }
    };
    const watch = (worker: ServiceWorker) => {
      worker.addEventListener('statechange', () => {
        if (worker.state === 'redundant' && !registration.waiting) {
          status.textContent = registration.active
            ? 'Offline update failed; the current version is still available.'
            : 'Offline setup failed; an internet connection may be required.';
          console.error('Service worker installation failed.');
        } else {
          report();
        }
      });
    };
    if (registration.installing) watch(registration.installing);
    registration.addEventListener('updatefound', () => {
      if (registration.installing) watch(registration.installing);
    });
    report();
  }).catch((error: unknown) => {
    status.textContent = 'Offline setup failed; an internet connection may be required.';
    console.error('Service worker registration failed:', error);
  });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const map = new MapView($('map') as HTMLCanvasElement);

const seedIn = $<HTMLInputElement>('seed'), edIn = $<HTMLSelectElement>('edition'), verIn = $<HTMLSelectElement>('version');
const largeIn = $<HTMLInputElement>('large');
const bedrockAckIn = $<HTMLInputElement>('bedrockAck');
const dimIn = $<HTMLSelectElement>('dimension');
const initialShare = readSharedMapState(new URLSearchParams(location.search));
type DimName = 'overworld' | 'nether' | 'end';
const DIM_OF: Record<DimName, -1 | 0 | 1> = { overworld: 0, nether: -1, end: 1 };
const dimName = (d: unknown): DimName => (d === 'nether' || d === 'end' ? d : 'overworld');

function updateVersionNote() {
  const vs = versionsFor(edIn.value as Edition);
  const selected = vs.find((v) => v.label === verIn.value);
  const approximateGenerator = edIn.value === 'bedrock' ? BEDROCK_APPROX_GENERATOR : LATEST_GENERATOR;
  const versionNote = selected?.approximate
    ? `This release uses the closest available generator (Java ${approximateGenerator.label}); newer biomes and structures are not supported.`
    : '';
  const javaNote = edIn.value === 'java'
    ? "Java maps use Cubiomes' generator model; terrain-dependent biome and structure details can differ from in-game."
    : '';
  const bedrockNote = edIn.value === 'bedrock'
    ? "Bedrock Overworld biomes use Java generation; structures use Bedrock's own placement. Spawn, strongholds and ones marked ≈ are approximate, as are Nether and End biomes."
    : '';
  const note = $('note');
  note.textContent = [versionNote, javaNote, bedrockNote].filter(Boolean).join(' ');
  note.hidden = !versionNote && !javaNote && !bedrockNote;
}

function fillVersions(selected?: string) {
  const vs = versionsFor(edIn.value as Edition);
  verIn.innerHTML = vs.map((v) => `<option value="${v.label}">${v.label}</option>`).join('');
  if (selected && vs.some((v) => v.label === selected)) verIn.value = selected;
  updateVersionNote();
  $('bedrockAckWrap').hidden = edIn.value !== 'bedrock';
}
edIn.onchange = () => {
  bedrockAckIn.checked = false;
  fillVersions();
};
verIn.onchange = () => {
  updateVersionNote();
};
fillVersions();

/** Dimension of the world on the map (the select can be changed without regenerating). */
let shownDim: DimName | null = null;
const dimensionViews = new DimensionViews();
function generate(at: { x: number; z: number } | null = null, sharedView?: { cx: number; cz: number; zoom: number }) {
  const edition = edIn.value as Edition;
  if (edition === 'bedrock' && !bedrockAckIn.checked) {
    $('status').textContent = 'Acknowledge the Bedrock accuracy warning before generating.';
    setSideOpen(true);
    bedrockAckIn.focus();
    return false;
  }
  const mc = versionsFor(edition).find((v) => v.label === verIn.value)!.mc;
  const { lo, hi } = seedParts(parseSeed(seedIn.value));
  if (!saveNotes()) return false;
  if (generated && shownDim) dimensionViews.remember(shownDim, map.getRememberableView());
  generated = { seed: seedIn.value.trim(), edition, version: verIn.value, large: largeIn.checked };
  dimensionViews.changeWorld(JSON.stringify(generated));
  $('accuracy').hidden = edition !== 'bedrock';
  document.body.dataset.edition = edition;
  shownDim = dimName(dimIn.value);
  const view = dimensionViews.target(shownDim, at, sharedView);
  map.setWorld(mc, lo, hi, largeIn.checked, DIM_OF[shownDim], null, edition === 'bedrock', view);
  updateStructureFilters(mc);
  updateShareUrl();
  refreshActive();
  refreshPortal();
  return true;
}
$('seedForm').onsubmit = (e) => { e.preventDefault(); if (generate()) setSideOpen(false); };
dimIn.onchange = () => updateDimStyling();

// --- saved seeds ---
const seeds = createSeedStore();
const savedEl = $('saved');
const savedMsg = $('savedMsg');
let syncUser: SyncUser | null = null;
let syncBusy = false, syncPending = false, syncPaused = false, syncTimer = 0;
function scheduleSync() {
  if (!syncUser || syncPaused) return;
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => { void runSync(); }, 1500);
}
const seedSearch = $<HTMLInputElement>('seedSearch');
const seedSort = $<HTMLSelectElement>('seedSort');
const compared = new Set<string>();
function showSavedMsg(msg: string, isError = false) {
  savedMsg.textContent = msg;
  savedMsg.classList.toggle('error', isError);
  savedMsg.hidden = !msg;
}
/** Runs a storage change; on failure shows the reason instead of pretending it worked. */
function attempt(fn: () => void, refresh = true) {
  try {
    fn();
    showSavedMsg('');
    scheduleSync();
  } catch (e) {
    showSavedMsg(e instanceof StorageError ? e.message : 'Something went wrong saving seeds.', true);
  }
  if (refresh) refreshSaved();
}
function refreshSaved() {
  const list = seeds.list();
  const ids = new Set(list.map((s) => s.id));
  for (const id of compared) if (!ids.has(id)) compared.delete(id);
  const query = seedSearch.value.trim().toLowerCase();
  const visible = list.filter((s) => [s.name, s.seed, ...s.tags].some((value) => value.toLowerCase().includes(query)));
  if (seedSort.value === 'name') visible.sort((a, b) => a.name.localeCompare(b.name));
  if (seedSort.value === 'rating') visible.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  savedEl.innerHTML = '';
  if (!list.length) savedEl.innerHTML = '<li class="empty">No saved seeds yet</li>';
  else if (!visible.length) savedEl.innerHTML = '<li class="empty">No matching seeds</li>';
  for (const s of visible) savedEl.append(savedRow(s));
  renderComparison(list.filter((s) => compared.has(s.id)));
  refreshActive(list);
}
seedSearch.oninput = () => refreshSaved();
seedSort.onchange = () => refreshSaved();

function renderComparison(list: SavedSeed[]) {
  const comparison = $('comparison');
  const table = $<HTMLTableElement>('compareTable');
  comparison.hidden = list.length === 0;
  table.replaceChildren();
  if (!list.length) return;
  const rows: [string, (s: SavedSeed) => string][] = [
    ['Name', (s) => s.name], ['Seed', (s) => s.seed], ['Edition', (s) => s.edition],
    ['Version', (s) => s.version], ['Dimension', (s) => s.dimension],
    ['My rating', (s) => s.rating === null ? 'Unrated' : `${s.rating}/5`],
    ['Tags', (s) => s.tags.join(', ') || '—'], ['Notes', (s) => s.notes || '—'],
    ['Pins', (s) => String(s.pins.length)], ['Visited', (s) => String(s.visited.length)],
  ];
  for (const [label, value] of rows) {
    const row = table.insertRow();
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    for (const seed of list) {
      const cell = row.insertCell();
      cell.textContent = value(seed);
    }
  }
}

// --- notes + visited structures, kept on the saved seed matching the map ---
let activeId: string | null = null;
let generated: { seed: string; edition: Edition; version: string; large: boolean } | null = null;
/** The saved seed whose notes are in the textarea, so typed text is never saved onto a different seed. */
let notesOwner: string | null = null;
const notesIn = $<HTMLTextAreaElement>('notes');
const notesDraft = createNotesDraft();
const hideVisitedIn = $<HTMLInputElement>('hideVisited');
let selected: { type: number; x: number; z: number } | null = null;
let notesTimer = 0;
/**
 * The saved seed for the generated world: same seed and edition, preferring the same version, then the one last
 * loaded/saved, then the newest. Dimension is ignored on purpose: one saved seed covers all three dimensions.
 */
function activeSeed(list = seeds.list()): SavedSeed | null {
  if (!generated) return null;
  const g = generated;
  const matches = (s: SavedSeed) => s.seed === g.seed && s.edition === g.edition;
  const exact = (s: SavedSeed) => matches(s) && currentVersionLabel(s.version) === g.version;
  return list.find((s) => s.id === activeId && exact(s)) ?? list.find(exact)
    ?? list.find((s) => s.id === activeId && matches(s)) ?? list.find(matches) ?? null;
}
function refreshActive(list = seeds.list()) {
  const s = activeSeed(list);
  const orphanedDraft = !!notesOwner && s?.id !== notesOwner && notesDraft.isDirty(notesIn.value);
  activeId = s?.id ?? null;
  $('notesHint').hidden = !!s || orphanedDraft;
  $('notesPanel').hidden = !s && !orphanedDraft;
  if (orphanedDraft) {
    $('notesFor').textContent = 'Unsaved notes for another seed';
    showSavedMsg('Your notes have unsaved changes. Copy them before leaving.', true);
  } else if (s) {
    $('notesFor').textContent = s.name;
    $('visitedCount').textContent = `${s.visited.length} visited · ${s.pins.length} pin${s.pins.length === 1 ? '' : 's'}`;
    notesIn.value = notesDraft.refresh(s.id, s.notes, notesIn.value);
  } else {
    notesIn.value = notesDraft.refresh(null, '', notesIn.value);
  }
  if (!orphanedDraft) notesOwner = s?.id ?? null;
  map.setVisited(new Set(s?.visited ?? []), hideVisitedIn.checked);
  map.setPins(s && shownDim ? s.pins.filter((p) => p.dimension === shownDim) : []);
  renderPins(s);
  renderPick(s);
}
function saveNotes(): boolean {
  clearTimeout(notesTimer);
  const s = seeds.list().find((x) => x.id === notesOwner);
  if (!notesDraft.isDirty(notesIn.value)) return true;
  if (!s) {
    showSavedMsg('This seed was removed elsewhere. Copy your unsaved notes before leaving.', true);
    return false;
  }
  if (notesDraft.hasConflict(s.notes, notesIn.value)) {
    const choice = prompt('Notes changed elsewhere. Type "device" to keep your draft, or "saved" to use the other version. Cancel keeps your draft unsaved.');
    if (choice?.trim().toLowerCase() === 'saved') {
      notesIn.value = notesDraft.accept(s.id, s.notes);
      return true;
    }
    if (choice?.trim().toLowerCase() !== 'device') {
      showSavedMsg('Your notes conflict with a newer version; your draft is not saved.', true);
      return false;
    }
  }
  if (s.notes === notesIn.value) { notesDraft.saved(notesIn.value); return true; }
  // no list rebuild: this runs on blur, and replacing the rows would swallow the click that caused it
  attempt(() => seeds.setNotes(s.id, notesIn.value), false);
  const saved = seeds.list().find((seed) => seed.id === s.id)?.notes === notesIn.value;
  if (saved) notesDraft.saved(notesIn.value);
  renderComparison(seeds.list().filter((seed) => compared.has(seed.id)));
  const row = savedEl.querySelector<HTMLElement>(`li[data-id="${s.id}"]`);
  if (row) row.title = notesIn.value;
  return saved;
}
notesIn.oninput = () => { clearTimeout(notesTimer); notesTimer = window.setTimeout(saveNotes, 500); };
notesIn.onblur = saveNotes;
window.addEventListener('pagehide', saveNotes);
hideVisitedIn.onchange = () => refreshActive();
function savedRow(s: SavedSeed) {
  const li = document.createElement('li');
  li.dataset.id = s.id;
  li.classList.add('seedRow');
  li.innerHTML = `<label class="compareCheck"><input type="checkbox" /> Compare</label><button type="button" class="meta"><b></b><small></small><small class="seedTags"></small></button><div class="seedActions"><button type="button" title="Edit tags">Tags</button><button type="button" title="Rename">✎</button><button type="button" title="Delete">✕</button></div><label class="seedRating">My rating <select aria-label="My rating"><option value="">Unrated</option><option value="1">1 / 5</option><option value="2">2 / 5</option><option value="3">3 / 5</option><option value="4">4 / 5</option><option value="5">5 / 5</option></select></label>`;
  li.querySelector('b')!.textContent = s.name;
  li.querySelector('.meta')!.setAttribute('aria-label', `Open map for ${s.name}`);
  const dimLabel = s.dimension === 'nether' ? ' · Nether' : s.dimension === 'end' ? ' · End' : '';
  const visitedLabel = s.visited.length ? ` · ${s.visited.length} visited` : '';
  const pinsLabel = s.pins.length ? ` · ${s.pins.length} pin${s.pins.length === 1 ? '' : 's'}` : '';
  li.querySelector('small')!.textContent = `${s.seed} · ${s.edition} ${s.version}${dimLabel}${visitedLabel}${pinsLabel}`;
  li.querySelector('.seedTags')!.textContent = s.tags.length ? `Tags: ${s.tags.join(', ')}` : '';
  if (s.notes) li.title = s.notes;
  li.onclick = () => { if (load(s)) setSideOpen(false); };
  const compare = li.querySelector<HTMLInputElement>('input')!;
  compare.checked = compared.has(s.id);
  compare.setAttribute('aria-label', `Compare ${s.name}`);
  const compareLabel = li.querySelector('.compareCheck')!;
  compareLabel.addEventListener('click', (e) => e.stopPropagation());
  compare.onchange = () => {
    if (compare.checked) compared.add(s.id); else compared.delete(s.id);
    renderComparison(seeds.list().filter((seed) => compared.has(seed.id)));
  };
  const ratingLabel = li.querySelector('.seedRating')!;
  ratingLabel.addEventListener('click', (e) => e.stopPropagation());
  const rating = li.querySelector('select')!;
  rating.setAttribute('aria-label', `My rating for ${s.name}`);
  rating.value = s.rating === null ? '' : String(s.rating);
  rating.onchange = () => attempt(() => seeds.setRating(s.id, rating.value ? Number(rating.value) : null));
  const [tags, ren, del] = li.querySelectorAll<HTMLButtonElement>('.seedActions button');
  tags.onclick = (e) => {
    e.stopPropagation();
    const value = prompt('Tags, separated by commas', s.tags.join(', '));
    if (value !== null) attempt(() => seeds.setTags(s.id, value.split(',')));
  };
  ren.onclick = (e) => {
    e.stopPropagation();
    const name = prompt('Rename seed', s.name);
    if (name?.trim()) attempt(() => seeds.rename(s.id, name));
  };
  del.onclick = (e) => {
    e.stopPropagation();
    if (confirm(`Delete "${s.name}"?`)) attempt(() => seeds.remove(s.id));
  };
  return li;
}
function load(s: { id?: string; seed: string; edition: Edition; version: string; dimension?: string }, sharedView?: { cx: number; cz: number; zoom: number }): boolean {
  if (!saveNotes()) return false;
  if (s.id) activeId = s.id;
  seedIn.value = s.seed; edIn.value = s.edition; fillVersions(currentVersionLabel(s.version));
  dimIn.value = dimName(s.dimension);
  updateDimStyling();
  return generate(null, sharedView);
}
$('save').onclick = () => {
  if (!seedIn.value.trim()) return;
  const name = prompt('Name for this seed', seedIn.value.trim());
  if (name === null) return;
  if (!saveNotes()) return;
  attempt(() => activeId = seeds.add({ name: name.trim() || seedIn.value.trim(), seed: seedIn.value.trim(), edition: edIn.value as Edition, version: verIn.value, dimension: dimName(dimIn.value), notes: '' }).id);
  // show the saved world so its notes and visits apply to what's on the map
  if (generated?.seed !== seedIn.value.trim() || generated?.edition !== edIn.value || generated?.version !== verIn.value) generate();
};
$('exportSeeds').onclick = () => {
  const url = URL.createObjectURL(new Blob([seeds.exportJson()], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'mc-mapper-seeds.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};
const importIn = $<HTMLInputElement>('importSeeds');
$('importBtn').onclick = () => importIn.click();
importIn.onchange = async () => {
  const file = importIn.files?.[0];
  importIn.value = '';
  if (!file) return;
  let text: string;
  try { text = await file.text(); } catch {
    showSavedMsg('Could not read that file.', true);
    return;
  }
  let added = 0;
  attempt(() => { added = seeds.importJson(text); });
  if (!savedMsg.classList.contains('error')) showSavedMsg(added ? `Imported ${added} seed${added === 1 ? '' : 's'}.` : 'No new seeds in that file.');
};

// --- pins, kept on the saved seed matching the map ---
const pinBtn = $<HTMLButtonElement>('pinBtn');
const pinTip = $('pinTip');
const pinsEl = $('pins');
const routeSelect = $<HTMLSelectElement>('routeSelect');
let routeOwner: string | null = null;
let selectedRoute: string | null = null;
let pinMode = false;
let selectedPin: string | null = null;
let pinTipTimer = 0;
const DIM_LABEL: Record<DimName, string> = { overworld: 'Overworld', nether: 'Nether', end: 'End' };
function showPinTip(msg: string, ms = 0) {
  clearTimeout(pinTipTimer);
  pinTip.textContent = msg;
  pinTip.hidden = !msg;
  if (msg && ms) pinTipTimer = window.setTimeout(() => showPinTip(''), ms);
}
function setPinMode(on: boolean) {
  const unavailable = on && !activeSeed();
  if (unavailable) on = false;
  if (on) map.setMeasureMode(false);
  showPinTip(unavailable ? 'Save this seed to drop pins.' : on ? 'Tap the map to drop a pin · Esc to cancel' : '', unavailable ? 3000 : 0);
  pinMode = on;
  pinBtn.setAttribute('aria-pressed', String(on));
  map.setPinMode(on);
}
pinBtn.onclick = () => setPinMode(!pinMode);
map.onPlace = (x, z) => {
  setPinMode(false);
  const s = activeSeed();
  if (!s || !shownDim) return showPinTip('Save this seed to drop pins.', 3000);
  const name = prompt(`Name this pin (X ${x}, Z ${z})`, 'Pin');
  if (name === null) return;
  let pin: Pin | null = null;
  attempt(() => { pin = seeds.addPin(s.id, { name, x, z, dimension: shownDim! }); });
  if (pin) map.selectPin((pin as Pin).id);
};
map.onSelectPin = (id) => {
  selectedPin = id;
  renderPick();
};
function renamePin(s: SavedSeed, p: Pin) {
  const name = prompt('Rename pin', p.name);
  if (name?.trim()) attempt(() => seeds.renamePin(s.id, p.id, name));
}
function removePin(s: SavedSeed, p: Pin) {
  if (confirm(`Remove pin "${p.name}"?`)) attempt(() => seeds.removePin(s.id, p.id));
}
/** Shows a pin, switching the map to its dimension first if needed. */
function goToPin(p: Pin) {
  if (shownDim !== p.dimension) {
    dimIn.value = p.dimension;
    updateDimStyling();
    if (!generate({ x: p.x, z: p.z })) return;
  } else map.goTo(p.x, p.z);
  setSideOpen(false);
  map.selectPin(p.id);
}
function renderPins(s: SavedSeed | null) {
  $('pinsHint').hidden = !!s;
  $('pinsPanel').hidden = !s;
  pinsEl.innerHTML = '';
  if (routeOwner !== s?.id) { routeOwner = s?.id ?? null; selectedRoute = null; }
  if (!s) { map.setRoute([]); return; }
  if (!s.routes.some((r) => r.id === selectedRoute)) selectedRoute = s.routes[0]?.id ?? null;
  const route = s.routes.find((r) => r.id === selectedRoute);
  routeSelect.replaceChildren();
  if (!s.routes.length) routeSelect.add(new Option('No routes yet', ''));
  for (const r of s.routes) routeSelect.add(new Option(`${r.name} · ${DIM_LABEL[r.dimension]}`, r.id));
  routeSelect.value = selectedRoute ?? '';
  $<HTMLButtonElement>('deleteRoute').disabled = !route;
  const byId = new Map(s.pins.map((p) => [p.id, p]));
  const routePins = route?.pinIds.map((id) => byId.get(id)).filter((p): p is Pin => !!p) ?? [];
  map.setRoute(route?.dimension === shownDim ? routePins : []);
  const routeList = $('routePins');
  routeList.replaceChildren();
  if (route && !routePins.length) routeList.innerHTML = '<li class="empty">Add pins from the list above</li>';
  routePins.forEach((p, index) => {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('b');
    name.textContent = `${index + 1}. ${p.name}`;
    meta.append(name);
    li.append(meta);
    for (const [label, title, action] of [
      ['↑', 'Move up', () => { const ids = [...route!.pinIds]; [ids[index - 1], ids[index]] = [ids[index], ids[index - 1]]; seeds.setRoutePins(s.id, route!.id, ids); }],
      ['↓', 'Move down', () => { const ids = [...route!.pinIds]; [ids[index], ids[index + 1]] = [ids[index + 1], ids[index]]; seeds.setRoutePins(s.id, route!.id, ids); }],
      ['✕', 'Remove from route', () => seeds.setRoutePins(s.id, route!.id, route!.pinIds.filter((id) => id !== p.id))],
    ] as const) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = label; btn.title = `${title}: ${p.name}`; btn.setAttribute('aria-label', btn.title);
      btn.disabled = (label === '↑' && index === 0) || (label === '↓' && index === routePins.length - 1);
      btn.onclick = () => attempt(action);
      li.append(btn);
    }
    routeList.append(li);
  });
  if (!s.pins.length) pinsEl.innerHTML = '<li class="empty">No pins yet</li>';
  // pins in the dimension on the map first
  const pins = [...s.pins].sort((a, b) => Number(b.dimension === shownDim) - Number(a.dimension === shownDim));
  for (const p of pins) {
    const li = document.createElement('li');
    li.innerHTML = `<div class="meta"><b></b><small></small></div>`;
    li.querySelector('b')!.textContent = p.name;
    li.querySelector('small')!.textContent = `X ${p.x}, Z ${p.z}${p.dimension === shownDim ? '' : ` · ${DIM_LABEL[p.dimension]}`}`;
    li.onclick = () => goToPin(p);
    const color = document.createElement('select');
    color.className = 'pinColor'; color.setAttribute('aria-label', `Color for ${p.name}`); color.title = `Color for ${p.name}`;
    const colorNames = ['Pink', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple'];
    PIN_COLORS.forEach((value, i) => color.add(new Option(colorNames[i], value)));
    color.value = p.color; color.style.backgroundColor = p.color;
    color.onclick = (e) => e.stopPropagation();
    color.onchange = () => attempt(() => seeds.setPinColor(s.id, p.id, color.value as PinColor));
    li.append(color);
    const addButton = (text: string, title: string, fn: () => void) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = text; btn.title = `${title}: ${p.name}`; btn.setAttribute('aria-label', btn.title);
      btn.onclick = (e) => { e.stopPropagation(); fn(); };
      li.append(btn);
      return btn;
    };
    const add = addButton('+', 'Add to selected route', () => {
      if (route) attempt(() => seeds.setRoutePins(s.id, route.id, [...route.pinIds, p.id]));
    });
    add.disabled = !route || route.dimension !== p.dimension || route.pinIds.includes(p.id);
    addButton('Copy', 'Copy coordinates', async () => {
      try {
        await navigator.clipboard.writeText(`${p.x} ${p.z}`);
        $('pinStatus').textContent = `Coordinates copied for ${p.name}.`;
      } catch {
        $('pinStatus').textContent = `Copy failed. Coordinates: X ${p.x}, Z ${p.z}.`;
      }
    }).className = 'routeAction';
    addButton('✎', 'Rename', () => renamePin(s, p));
    addButton('✕', 'Remove', () => removePin(s, p));
    pinsEl.append(li);
  }
}
routeSelect.onchange = () => { selectedRoute = routeSelect.value || null; renderPins(activeSeed()); };
$('newRoute').onclick = () => {
  const s = activeSeed();
  if (!s || !shownDim) return;
  const name = prompt(`Name this ${DIM_LABEL[shownDim]} route`, 'Route');
  if (name === null) return;
  attempt(() => { selectedRoute = seeds.addRoute(s.id, name, shownDim!).id; });
};
$('deleteRoute').onclick = () => {
  const s = activeSeed(), route = s?.routes.find((r) => r.id === selectedRoute);
  if (s && route && confirm(`Delete route "${route.name}"? Pins will be kept.`))
    attempt(() => seeds.removeRoute(s.id, route.id));
};

// --- nether portal calculator ---
const owX = $<HTMLInputElement>('owX'), owZ = $<HTMLInputElement>('owZ');
const neX = $<HTMLInputElement>('neX'), neZ = $<HTMLInputElement>('neZ');
/** Fills the other side from the side just typed in; returns false if that side isn't two numbers. */
function convert(from: 'overworld' | 'nether'): boolean {
  const [ix, iz, ox, oz] = from === 'overworld' ? [owX, owZ, neX, neZ] : [neX, neZ, owX, owZ];
  const x = parseCoord(ix.value), z = parseCoord(iz.value);
  if (x === null || z === null) { ox.value = oz.value = ''; refreshPortal(); return false; }
  const out = from === 'overworld' ? toNether(x, z) : toOverworld(x, z);
  ox.value = String(out.x); oz.value = String(out.z);
  refreshPortal();
  return true;
}
function portalTarget(dim: 'overworld' | 'nether') {
  const [ix, iz] = dim === 'overworld' ? [owX, owZ] : [neX, neZ];
  const x = parseCoord(ix.value), z = parseCoord(iz.value);
  return x === null || z === null ? null : { x, z };
}
function refreshPortal() {
  $<HTMLButtonElement>('showOw').disabled = !generated || !portalTarget('overworld');
  $<HTMLButtonElement>('showNe').disabled = !generated || !portalTarget('nether');
  $<HTMLButtonElement>('portalCenter').disabled = !generated || shownDim === 'end';
}
owX.oninput = owZ.oninput = () => convert('overworld');
neX.oninput = neZ.oninput = () => convert('nether');
/** Puts a coordinate into one side of the calculator and fills in the other. */
function fillPortal(from: 'overworld' | 'nether', x: number, z: number) {
  const [ix, iz] = from === 'overworld' ? [owX, owZ] : [neX, neZ];
  ix.value = String(x); iz.value = String(z);
  convert(from);
}
$('portalCenter').onclick = () => {
  const c = map.center();
  fillPortal(shownDim === 'nether' ? 'nether' : 'overworld', c.x, c.z);
};
function showPortal(dim: 'overworld' | 'nether') {
  const at = portalTarget(dim);
  if (!at || !generated) return;
  if (shownDim === dim) {
    setSideOpen(false);
    return map.goTo(at.x, at.z);
  }
  dimIn.value = dim;
  updateDimStyling();
  if (generate(at)) setSideOpen(false);
}
$('showOw').onclick = () => showPortal('overworld');
$('showNe').onclick = () => showPortal('nether');
refreshPortal();

// --- structure + biome filters ---
const DEFAULT_ON_KEYS = new Set(['village', 'outpost', 'mansion', 'monument', 'stronghold', 'fortress', 'bastion', 'end_city']);
const structOn = initialShare.structures ?? new Set(STRUCTURES.filter((s) => DEFAULT_ON_KEYS.has(s.key)).map((s) => s.type));
const structEls: Record<DimName, HTMLElement> = { overworld: $('structsOverworld'), nether: $('structsNether'), end: $('structsEnd') };
const dimNameOf = (d: -1 | 0 | 1 | undefined): DimName => (d === -1 ? 'nether' : d === 1 ? 'end' : 'overworld');
const structRows = STRUCTURES.map((s) => {
  const row = document.createElement('div');
  row.className = 'filterRow';
  const l = document.createElement('label');
  l.className = 'opt';
  row.dataset.dim = String(s.dim ?? 0);
  if (s.bedrockApprox) l.dataset.approx = '';
  l.innerHTML = `<input type="checkbox"><i style="background:${s.color}"></i><span></span>`;
  l.querySelector('span')!.textContent = `${s.icon} ${s.name}`;
  l.querySelector('input')!.onchange = (e) => {
    (e.target as HTMLInputElement).checked ? structOn.add(s.type) : structOn.delete(s.type);
    map.setStructures(availableStructureTypes());
    updateShareUrl();
  };
  row.append(l);
  structEls[dimNameOf(s.dim)].append(row);
  return row;
});
let structureMc = versionsFor(edIn.value as Edition).find((v) => v.label === verIn.value)!.mc;
function availableStructureTypes() {
  return new Set(STRUCTURES.filter((s) => structOn.has(s.type) && isStructureAvailable(s, structureMc)).map((s) => s.type));
}
function updateStructureFilters(mc: number) {
  structureMc = mc;
  for (const [index, s] of STRUCTURES.entries()) {
    const row = structRows[index];
    const input = row.querySelector('input')!;
    const available = isStructureAvailable(s, mc);
    input.disabled = !available;
    input.checked = available && structOn.has(s.type);
    const confidence = structureConfidence(s, generated?.edition ?? edIn.value as Edition,
      !!versionsFor(generated?.edition ?? edIn.value as Edition).find((v) => v.label === (generated?.version ?? verIn.value))?.approximate);
    const name = row.querySelector('span')!;
    name.textContent = `${s.icon} ${s.name}`;
    const detail = document.createElement('small');
    detail.className = 'confidence';
    detail.textContent = confidence.level;
    name.append(detail);
    row.title = available ? confidence.detail : `${s.name} is unavailable in the selected generator version. ${confidence.detail}`;
  }
  map.setStructures(availableStructureTypes());
}
updateStructureFilters(structureMc);

// --- side-by-side structure comparison ---
const compareStructure = $<HTMLSelectElement>('compareStructure');
const compareJava = $<HTMLSelectElement>('compareJava');
const compareBedrock = $<HTMLSelectElement>('compareBedrock');
compareStructure.innerHTML = STRUCTURES.map((s) => `<option value="${s.type}">${s.icon} ${s.name}</option>`).join('');
for (const [select, edition] of [[compareJava, 'java'], [compareBedrock, 'bedrock']] as const)
  select.innerHTML = versionsFor(edition).map((v) => `<option value="${v.label}">${v.label}</option>`).join('');
let compareGeneration = 0;
let cancelComparison: (() => void)[] = [];
$('compareRun').onclick = async () => {
  if (!generated) { $('compareStatus').textContent = 'Generate a map first.'; return; }
  if (!$<HTMLInputElement>('compareAck').checked) {
    $('compareStatus').textContent = 'Acknowledge the Bedrock accuracy warning before comparing.';
    $<HTMLInputElement>('compareAck').focus();
    return;
  }
  const generation = ++compareGeneration;
  cancelComparison.forEach((cancel) => cancel());
  cancelComparison = [];
  $('compareResults').hidden = true;
  $('compareStatus').textContent = 'Comparing…';
  const structure = STRUCTURES.find((s) => s.type === Number(compareStructure.value))!;
  const center = map.center();
  const snapshot = { ...generated };
  const world = { ...seedParts(parseSeed(snapshot.seed)), large: snapshot.large, dim: structure.dim ?? 0,
    type: structure.type, x: center.x, z: center.z };
  const selections = [
    { edition: 'java' as const, version: versionsFor('java').find((v) => v.label === compareJava.value)! },
    { edition: 'bedrock' as const, version: versionsFor('bedrock').find((v) => v.label === compareBedrock.value)! },
  ];
  try {
    const results = await Promise.all(selections.map(({ edition, version }) => {
      if (!isStructureAvailable(structure, version.mc)) return Promise.resolve(null);
      const request = compareStructures({ ...world, edition, mc: version.mc });
      cancelComparison.push(request.cancel);
      return request.result;
    }));
    if (generation !== compareGeneration) return;
    cancelComparison = [];
    const container = $('compareResults');
    container.replaceChildren();
    const description = document.createElement('p');
    description.className = 'hint';
    description.textContent = `${structure.name} · ${dimNameOf(structure.dim)} · seed ${snapshot.seed} · center X ${center.x}, Z ${center.z} · ±${COMPARISON_RADIUS} blocks${snapshot.large ? ' · large biomes' : ''}.`;
    const columns = document.createElement('div');
    columns.className = 'compareColumns';
    for (const [index, { edition, version }] of selections.entries()) {
      const section = document.createElement('section');
      const heading = document.createElement('h4');
      heading.textContent = `${edition === 'java' ? 'Java' : 'Bedrock'} ${version.label}`;
      const detail = document.createElement('p');
      detail.className = 'confidence';
      const confidence = structureConfidence(structure, edition, !!version.approximate);
      detail.textContent = `${confidence.level}: ${confidence.detail}`;
      section.append(heading, detail);
      const result = results[index];
      if (!result) {
        section.append(Object.assign(document.createElement('p'), { textContent: 'Unavailable in this generator.' }));
      } else if (!result.points.length) {
        section.append(Object.assign(document.createElement('p'), { textContent: 'No results in this area.' }));
      } else {
        const list = document.createElement('ul');
        for (let i = 0; i < Math.min(result.points.length, 200); i += 2)
          list.append(Object.assign(document.createElement('li'), { textContent: `X ${result.points[i]}, Z ${result.points[i + 1]}` }));
        section.append(list);
        if (result.points.length > 200 || result.truncated)
          section.append(Object.assign(document.createElement('p'), { className: 'note', textContent: 'Results truncated; only the first 100 are shown.' }));
      }
      columns.append(section);
    }
    container.append(description, columns);
    container.hidden = false;
    $('compareStatus').textContent = '';
  } catch (error) {
    if (generation !== compareGeneration) return;
    cancelComparison.forEach((cancel) => cancel());
    cancelComparison = [];
    $('compareStatus').textContent = `Comparison failed: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const biomeOn = initialShare.biomes ?? new Set<number>();
const surfaceBiomes = BIOMES.filter((b) => !b.underground);
const biomeEls: Record<DimName, HTMLElement> = { overworld: $('biomesOverworld'), nether: $('biomesNether'), end: $('biomesEnd') };
const biomeRows = surfaceBiomes.map((b) => {
  const row = document.createElement('div');
  row.className = 'filterRow';
  const l = document.createElement('label');
  l.className = 'opt';
  row.dataset.dim = String(b.dim);
  l.innerHTML = `<input type="checkbox" ${biomeOn.has(b.id) ? 'checked' : ''}><i style="background:rgb(${b.color})"></i>${b.name}`;
  l.querySelector('input')!.onchange = (e) => {
    (e.target as HTMLInputElement).checked ? biomeOn.add(b.id) : biomeOn.delete(b.id);
    map.setBiomeFilter(new Set(biomeOn));
    updateShareUrl();
  };
  row.append(l);
  biomeEls[dimNameOf(b.dim)].append(row);
  return row;
});
map.setBiomeFilter(new Set(biomeOn));

function filterList(prefix: 'struct' | 'biome', items: { id: number; name: string; row: HTMLElement }[]) {
  let storage: Storage | null = null;
  try { storage = localStorage; } catch { /* reported by the favorites store */ }
  const store = createFilterFavorites(storage, `mc-mapper:${prefix}-favorites:v1`, new Set(items.map((item) => item.id)));
  const status = $(`${prefix}FavoritesStatus`);
  const search = $<HTMLInputElement>(`${prefix}Search`);
  const only = $<HTMLInputElement>(`${prefix}FavoritesOnly`);
  let favorites = new Set<number>();
  let available = true;
  const showError = (error: unknown) => {
    status.textContent = error instanceof Error ? error.message : 'Could not access filter favorites.';
    status.hidden = false;
  };
  try { favorites = store.read(); } catch (error) { available = false; showError(error); }
  const refresh = () => {
    for (const item of items) {
      const favorite = favorites.has(item.id);
      item.row.hidden = !matchesFilter(item.name, search.value, favorite, only.checked);
      const button = item.row.querySelector<HTMLButtonElement>('.favorite')!;
      button.textContent = favorite ? '★' : '☆';
      button.setAttribute('aria-pressed', String(favorite));
      button.setAttribute('aria-label', `${favorite ? 'Remove' : 'Add'} ${item.name} ${favorite ? 'from' : 'to'} favorites`);
    }
  };
  for (const item of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'favorite';
    button.disabled = !available;
    button.onclick = () => {
      const next = new Set(favorites);
      if (next.has(item.id)) next.delete(item.id); else next.add(item.id);
      try {
        store.write(next);
        favorites = next;
        status.hidden = true;
        refresh();
      } catch (error) { showError(error); }
    };
    item.row.append(button);
  }
  search.oninput = only.onchange = refresh;
  refresh();
}
filterList('struct', STRUCTURES.map((s, i) => ({ id: s.type, name: s.name, row: structRows[i] })));
filterList('biome', surfaceBiomes.map((b, i) => ({ id: b.id, name: b.name, row: biomeRows[i] })));

function setStructures(ids: Iterable<number>) {
  structOn.clear();
  for (const id of ids) structOn.add(id);
  updateStructureFilters(structureMc);
  updateShareUrl();
}
$('structDefault').onclick = () => setStructures(STRUCTURES.filter((s) => DEFAULT_ON_KEYS.has(s.key)).map((s) => s.type));
$('structAll').onclick = () => setStructures(STRUCTURES.filter((s) => isStructureAvailable(s, structureMc)).map((s) => s.type));
$('structClear').onclick = () => setStructures([]);
function setBiomes(ids: Iterable<number>) {
  biomeOn.clear();
  for (const id of ids) biomeOn.add(id);
  surfaceBiomes.forEach((b, i) => { biomeRows[i].querySelector('input')!.checked = biomeOn.has(b.id); });
  map.setBiomeFilter(new Set(biomeOn));
  updateShareUrl();
}
$('biomeAll').onclick = () => setBiomes(surfaceBiomes.map((b) => b.id));
$('biomeClear').onclick = () => setBiomes([]);

function updateDimStyling() {
  const dim = String(DIM_OF[dimName(dimIn.value)]);
  for (const r of [...structRows, ...biomeRows]) r.classList.toggle('otherDim', r.dataset.dim !== dim);
}
updateDimStyling();

// --- drawer (phones only; the classes have no effect on wide screens) ---
const openBtn = $('openSide');
function setSideOpen(open: boolean) {
  document.body.classList.toggle('sideOpen', open);
  openBtn.setAttribute('aria-expanded', String(open));
}
openBtn.onclick = () => setSideOpen(true);
$('closeSide').onclick = () => setSideOpen(false);
$('scrim').onclick = () => setSideOpen(false);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setSideOpen(false); if (pinMode) setPinMode(false); map.setMeasureMode(false); } });

// --- what's new ---
const changelog = createChangelogSeen(CHANGELOG, seeds.list().length > 0);
const changelogDlg = $<HTMLDialogElement>('changelog');
const whatsNewBtn = $('whatsNew');
function refreshWhatsNewDot() {
  const n = changelog.unseen().length;
  whatsNewBtn.classList.toggle('hasNew', n > 0);
  openBtn.classList.toggle('hasNew', n > 0); // the button is hidden in the closed drawer on phones
  whatsNewBtn.title = n ? `${n} new update${n === 1 ? '' : 's'}` : '';
}
function renderChangelog() {
  const fresh = new Set(changelog.unseen().map((e) => e.id));
  const list = $('changelogList');
  list.innerHTML = '';
  for (const e of CHANGELOG) {
    const sec = document.createElement('section');
    sec.innerHTML = '<h3></h3><time></time><ul></ul>';
    sec.querySelector('h3')!.textContent = e.title;
    if (fresh.has(e.id)) sec.querySelector('h3')!.insertAdjacentHTML('beforeend', ' <span class="newTag">New</span>');
    const time = sec.querySelector('time')!;
    time.dateTime = e.date;
    time.textContent = new Date(`${e.date}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    for (const item of e.items) sec.querySelector('ul')!.append(Object.assign(document.createElement('li'), { textContent: item }));
    list.append(sec);
  }
}
whatsNewBtn.onclick = () => {
  renderChangelog(); // before marking seen, so the "New" tags show this once
  changelog.markSeen();
  refreshWhatsNewDot();
  changelogDlg.showModal();
};
$('closeChangelog').onclick = () => changelogDlg.close();
// click on the backdrop (outside the dialog box) closes it
changelogDlg.onclick = (e) => { if (e.target === changelogDlg) changelogDlg.close(); };
refreshWhatsNewDot();

// --- HUD ---
map.onHover = (x, z, biome) => ($('coords').textContent = `X ${x}  Z ${z}${biome ? ' · ' + biome : ''}`);
map.onStatus = (m) => ($('status').textContent = m);
map.onSelect = (f) => {
  selected = f;
  renderPick();
};
function renderPick(saved = activeSeed()) {
  const el = $('pick');
  const pin = selectedPin ? saved?.pins.find((p) => p.id === selectedPin) : undefined;
  if (saved && pin) return renderPinPick(el, saved, pin);
  const f = selected;
  el.hidden = !f;
  if (!f) return;
  const def = STRUCTURES.find((s) => s.type === f.type)!;
  el.innerHTML = `<b>${def.icon} ${def.name}</b><br>X ${f.x}, Z ${f.z}<br><code>/tp @s ${f.x} ~ ${f.z}</code>`;
  if (generated) {
    const confidence = structureConfidence(def, generated.edition, !!versionsFor(generated.edition).find((v) => v.label === generated!.version)?.approximate);
    const detail = document.createElement('p');
    detail.className = 'hint';
    detail.textContent = `${confidence.level}: ${confidence.detail}`;
    el.append(detail);
  }
  if (generated?.edition === 'bedrock')
    el.insertAdjacentHTML('beforeend', '<p class="note">Some Bedrock results remain approximate. Verify in-game before relying on these coordinates.</p>');
  if (def.dim !== 1) el.append(portalPick(structureKey(f.type, f.x, f.z), f, def.dim === -1 ? 'nether' : 'overworld'));
  if (!saved) {
    el.insertAdjacentHTML('beforeend', '<p class="hint">Save this seed to mark structures visited.</p>');
    return;
  }
  const key = structureKey(f.type, f.x, f.z);
  const visited = saved.visited.includes(key);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = visited ? 'done' : '';
  btn.textContent = visited ? '✓ Visited (undo)' : 'Mark visited';
  btn.onclick = () => attempt(() => seeds.setVisited(saved.id, key, !visited));
  el.append(btn);
}
function renderPinPick(el: HTMLElement, saved: SavedSeed, p: Pin) {
  el.hidden = false;
  el.innerHTML = `<b></b><br>X ${p.x}, Z ${p.z}<br><code>/tp @s ${p.x} ~ ${p.z}</code>`;
  el.querySelector('b')!.textContent = `📍 ${p.name}`;
  if (p.dimension !== 'end') el.append(portalPick(`pin:${p.id}`, p, p.dimension));
  const row = document.createElement('div');
  row.className = 'row';
  for (const [label, fn] of [['Rename', renamePin], ['Remove', removePin]] as const) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'alt';
    btn.textContent = label;
    btn.onclick = () => fn(saved, p);
    row.append(btn);
  }
  el.append(row);
}
/** Structure or pin whose portal coordinates are showing in the popup, so re-renders (e.g. Mark visited) keep them. */
let portalShownFor: string | null = null;
/** "Portal coords" button for the selected marker; once clicked, the matching spot in the other dimension. */
function portalPick(key: string, f: { x: number; z: number }, from: 'overworld' | 'nether') {
  const to = from === 'overworld' ? 'nether' : 'overworld';
  const wrap = document.createElement('div');
  wrap.className = 'pickPortal';
  if (portalShownFor !== key) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'alt';
    btn.textContent = `${to === 'nether' ? 'Nether' : 'Overworld'} portal coords`;
    btn.onclick = () => { portalShownFor = key; fillPortal(from, f.x, f.z); renderPick(); };
    wrap.append(btn);
    return wrap;
  }
  const at = from === 'overworld' ? toNether(f.x, f.z) : toOverworld(f.x, f.z);
  wrap.innerHTML = `<span>${to === 'nether' ? 'Nether' : 'Overworld'}: X ${at.x}, Z ${at.z}</span>`;
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'alt';
  go.textContent = `Show in ${to === 'nether' ? 'Nether' : 'Overworld'}`;
  go.onclick = () => showPortal(to);
  wrap.append(go);
  return wrap;
}
$('goto').onsubmit = (e) => {
  e.preventDefault();
  const x = parseMapCoordinate($<HTMLInputElement>('gx').value), z = parseMapCoordinate($<HTMLInputElement>('gz').value);
  if (x === null || z === null) {
    $('gotoError').textContent = 'Enter X and Z within ±30,000,000.';
    return;
  }
  $('gotoError').textContent = '';
  map.goTo(x, z);
};
$('spawn').onclick = () => map.goToSpawn();
$('zoomIn').onclick = () => map.zoomBy(2);
$('zoomOut').onclick = () => map.zoomBy(0.5);
map.onViewChange = updateShareUrl;

// --- map utilities ---
const chunkBorders = $<HTMLInputElement>('chunkBorders'), gridOverlay = $<HTMLInputElement>('gridOverlay');
chunkBorders.onchange = gridOverlay.onchange = () => {
  map.setOverlays(chunkBorders.checked, gridOverlay.checked);
};
map.onScale = (blocks, pixels, chunksVisible) => {
  $('scaleLabel').textContent = `${blocks.toLocaleString()} blocks`;
  $('scaleBar').style.width = `${pixels}px`;
  $('chunkHint').hidden = !chunkBorders.checked || chunksVisible;
};
const measureBtn = $<HTMLButtonElement>('measure');
measureBtn.onclick = () => {
  const on = measureBtn.getAttribute('aria-pressed') !== 'true';
  if (on) { setPinMode(false); setSideOpen(false); }
  map.setMeasureMode(on);
};
$('clearMeasure').onclick = () => map.clearMeasurement();
map.onMeasure = (points, measuring) => {
  measureBtn.setAttribute('aria-pressed', String(measuring));
  measureBtn.textContent = measuring ? 'Cancel measuring' : 'Measure distance';
  const [a, b] = points;
  $('measureInfo').textContent = b
    ? `X ${a.x}, Z ${a.z} to X ${b.x}, Z ${b.z}: ${distance(a, b).toLocaleString(undefined, { maximumFractionDigits: 2 })} blocks horizontally.`
    : measuring ? (a ? `Start: X ${a.x}, Z ${a.z}. Select an end point.` : 'Select the first point on the map.')
      : 'Measure horizontal distance by selecting two map points.';
  showPinTip(measuring ? (a ? 'Select the end point · Esc to cancel' : 'Select the first point · Esc to cancel')
    : b ? $('measureInfo').textContent! : '');
};
const counts = $<HTMLDetailsElement>('counts');
counts.ontoggle = () => map.setStatsEnabled(counts.open);
map.onStats = (biomes, missing, structures, state) => {
  const biomeList = [...biomes].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${biomeName(id)}: ${n}`).join(' · ');
  const structureList = [...structures].sort((a, b) => b[1] - a[1]).map(([type, n]) => `${STRUCTURES.find((s) => s.type === type)?.name ?? `Type ${type}`}: ${n}`).join(' · ');
  const biomeText = biomeList || 'No loaded samples';
  const structureText = state === 'loading' ? 'Loading…' : state === 'unavailable' ? 'Unavailable; generate a world or zoom in.' : structureList || 'None';
  $('countResults').textContent = `Biome samples${missing ? ` (${missing} samples still loading)` : ''}: ${biomeText}. Structures: ${structureText}.`;
};

function updateShareUrl() {
  if (!generated) return;
  const url = new URL(location.href);
  const params = new URLSearchParams({
    seed: generated.seed,
    edition: generated.edition,
    version: generated.version,
    dimension: shownDim ?? 'overworld',
  });
  writeSharedMapState(params, {
    view: map.getView(),
    structures: structOn,
    biomes: biomeOn,
    large: generated.large,
  });
  url.search = params.toString();
  history.replaceState(null, '', url);
}

const shareStatus = $<HTMLElement>('shareStatus');
$<HTMLButtonElement>('copyLink').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    shareStatus.textContent = 'Link copied';
  } catch {
    shareStatus.textContent = 'Copy failed; copy the address bar URL.';
  }
};

// --- optional account sync ---
const syncStatus = $('syncStatus');
const syncSignIn = $<HTMLButtonElement>('syncSignIn');
const syncNow = $<HTMLButtonElement>('syncNow');
const syncSignOut = $<HTMLButtonElement>('syncSignOut');
const conflictDialog = $<HTMLDialogElement>('syncConflict');

function syncControls() {
  syncSignIn.hidden = !!syncUser;
  syncNow.hidden = !syncUser;
  syncSignOut.hidden = !syncUser;
  syncSignIn.disabled = syncNow.disabled = syncSignOut.disabled = syncBusy;
}

function resolveConflict(conflict: Conflict): Promise<'local' | 'cloud' | null> {
  $('syncConflictHint').textContent = conflict.reason === 'uncertain-upload'
    ? 'A previous upload may not have completed, and cloud data changed afterward. Choose which version to keep. A deleted version is shown as “Deleted”. Cancel leaves both sides unchanged.'
    : 'Choose which version to keep. A deleted version is shown as “Deleted”. Cancel leaves both sides unchanged.';
  $('syncLocal').textContent = conflict.local ? JSON.stringify(conflict.local, null, 2) : 'Deleted';
  $('syncCloud').textContent = conflict.cloud ? JSON.stringify(conflict.cloud, null, 2) : 'Deleted';
  return new Promise((resolve) => {
    let choice: 'local' | 'cloud' | null = null;
    $('syncKeepLocal').onclick = () => { choice = 'local'; conflictDialog.close(); };
    $('syncKeepCloud').onclick = () => { choice = 'cloud'; conflictDialog.close(); };
    $('syncCancel').onclick = () => conflictDialog.close();
    conflictDialog.onclose = () => resolve(choice);
    conflictDialog.showModal();
  });
}

function flushNotesForSync() {
  if (!saveNotes()) throw new SyncError('Sync paused until your unsaved notes are resolved. Select Sync now to retry.', 'cancelled');
  const saved = seeds.list().find((s) => s.id === notesOwner);
  if (saved && saved.notes !== notesIn.value) throw new StorageError('Could not save your notes; sync stopped.');
}

async function runSync() {
  if (!syncUser) return;
  if (syncBusy) { syncPending = true; return; }
  syncBusy = true;
  syncControls();
  syncStatus.textContent = 'Syncing…';
  try {
    const user = syncUser;
    await withSyncLock(navigator.locks, () => syncSeeds(user, seeds, localStorage, resolveConflict, flushNotesForSync));
    refreshSaved();
    syncStatus.textContent = `Synced with GitHub as ${syncUser.login}.`;
  } catch (e) {
    if (e instanceof SyncError && e.reason === 'cancelled') { syncPaused = true; syncPending = false; clearTimeout(syncTimer); }
    if (e instanceof SyncError && (e.reason === 'session' || e.reason === 'account')) {
      syncUser = null;
      syncPending = false;
      clearTimeout(syncTimer);
    }
    syncStatus.textContent = e instanceof Error ? e.message : 'Cloud sync failed.';
  } finally {
    syncBusy = false;
    syncControls();
    if (syncPending) { syncPending = false; scheduleSync(); }
  }
}

syncSignIn.onclick = () => { location.assign('/auth/github'); };
syncNow.onclick = () => { syncPaused = false; void runSync(); };
syncSignOut.onclick = async () => {
  syncBusy = true;
  syncControls();
  try {
    if (!syncUser) return;
    await signOut(syncUser);
    syncUser = null;
    clearTimeout(syncTimer);
    syncStatus.textContent = 'Signed out. Seeds remain on this device and in your account.';
  } catch (e) {
    if (e instanceof SyncError && (e.reason === 'session' || e.reason === 'account')) syncUser = null;
    syncStatus.textContent = e instanceof Error ? e.message : 'Could not sign out.';
  } finally {
    syncBusy = false;
    syncControls();
  }
};
async function initSync() {
  try {
    const url = new URL(location.href);
    const authError = url.searchParams.get('auth_error');
    if (authError) {
      url.searchParams.delete('auth_error');
      history.replaceState(null, '', url);
    }
    syncUser = await getSyncUser();
    syncControls();
    if (authError) syncStatus.textContent = `GitHub sign-in failed (${authError}). Please try again.`;
    else if (syncUser) await runSync();
    else syncStatus.textContent = 'Not signed in. Your seeds stay on this device.';
  } catch (e) {
    syncStatus.textContent = e instanceof Error ? `Cloud sync unavailable: ${e.message}` : 'Cloud sync unavailable.';
  }
}
window.addEventListener('online', scheduleSync);
startSyncPolling(() => !!syncUser && !syncPaused && navigator.onLine, scheduleSync);
window.addEventListener('storage', (event) => {
  if (event.key === 'mc-mapper:seeds:v1') { refreshSaved(); scheduleSync(); }
});

// --- boot: seed from URL, else first saved ---
refreshSaved();
const q = new URLSearchParams(location.search);
// With nothing to show yet, start with the drawer open so the seed box is visible on phones.
if (!q.get('seed')) setSideOpen(true);
else {
  largeIn.checked = initialShare.large ?? false;
  load({ seed: q.get('seed')!, edition: (q.get('edition') as Edition) || 'java', version: q.get('version') || '', dimension: q.get('dimension') || '' }, initialShare.view);
}
void initSync();

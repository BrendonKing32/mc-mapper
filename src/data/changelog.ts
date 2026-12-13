/**
 * What's new, newest first. Add an entry at the top when shipping something users will notice; `id` must be unique
 * and never change (it's how the app remembers what each browser has already seen).
 */
export type ChangelogEntry = { id: string; date: string; title: string; items: string[] };

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: '2026-12-12-cloud-seed-sync',
    date: '2026-12-12',
    title: 'Optional cloud seed sync',
    items: [
      'Sign in with GitHub to sync saved seeds, notes, visited structures, pins, routes, tags and ratings between devices when cloud sync is configured.',
      'Conflicting changes are yours to resolve. Local storage and JSON export/import remain available without signing in.',
    ],
  },
  {
    id: '2026-12-12-offline',
    date: '2026-12-12',
    title: 'Offline and installable',
    items: [
      'Install MC Mapper from your browser and use it offline after the app finishes setting up.',
      'Updates apply after all MC Mapper tabs are closed, keeping open maps running on their current version.',
    ],
  },
  {
    id: '2026-12-12-generator-26-4',
    date: '2026-12-12',
    title: 'Java 26.2+ generation',
    items: [
      'Java 26.2, 26.3 and 26.4 now use versioned Cubiomes generation data; Dappled Forest and Abandoned Camp markers are available from 26.3.',
      'Sulfur and ice cave biomes are included in generator data but remain hidden because the map displays surface biomes only.',
      'Bedrock 26.52 remains an explicitly approximate mapping based on Java 26.1.2 generation.',
    ],
  },
  {
    id: '2026-12-12-bedrock-confidence',
    date: '2026-12-12',
    title: 'Structure confidence and edition comparison',
    items: [
      'Structure filters and marker details explain the evidence and limitations behind each prediction.',
      'Compare Java and Bedrock structure coordinates side by side around the map center, with separately selected versions.',
    ],
  },
  {
    id: '2026-12-12-map-utilities',
    date: '2026-12-12',
    title: 'Map utilities',
    items: [
      'Toggle chunk borders and an adaptive grid, use the scale bar, or measure horizontal distances between map points.',
      'View sampled biome and visible structure counts, and jump to validated X/Z coordinates.',
    ],
  },
  {
    id: '2026-12-12-waypoint-routes',
    date: '2026-12-12',
    title: 'Waypoint routes',
    items: [
      'Color your pins and copy their coordinates from the sidebar.',
      'Create routes from pins in the same dimension, reorder stops, and see the selected route on the map. Routes are saved and included in exports.',
    ],
  },
  {
    id: '2026-12-12-dimension-views',
    date: '2026-12-12',
    title: 'Dimension navigation',
    items: [
      'The map remembers its center and zoom separately in the Overworld, Nether and End while the page is open.',
      'Pin and portal jumps still take you directly to their destination.',
    ],
  },
  {
    id: '2026-12-12-searchable-filters',
    date: '2026-12-12',
    title: 'Searchable filters and favorites',
    items: [
      'Search structure and biome filters, use selection shortcuts, and star favorites for quick access.',
      'Favorites stay in this browser; shared links continue to include the active filters.',
    ],
  },
  {
    id: '2026-12-12-seed-browser',
    date: '2026-12-12',
    title: 'Compare saved seeds',
    items: [
      'Search and tag saved seeds, give them a personal rating, and compare selected seeds side by side.',
      'Export and import collections with tags and ratings. Collections stay local unless you sync or share the file.',
    ],
  },
  {
    id: '2026-11-09-generator-26-1-2',
    date: '2026-11-09',
    title: 'Updated biome generator',
    items: [
      'Java versions through 26.1.2 now use updated generation data, including the expanded Pale Gardens and woodland mansions in Pale Gardens from 1.21.5.',
      'Java 26.3 and Bedrock 26.52 use this newer generator as an approximation; newer biomes and structures are still unsupported.',
      'Saved seeds and links for older versions keep their original generators; the latest-release approximations use the updated data.',
    ],
  },
  {
    id: '2026-10-10-current-versions',
    date: '2026-10-10',
    title: 'Current Minecraft versions',
    items: [
      'Java 26.3 and Bedrock 26.52 are now available in the version selectors.',
      'Until the generator supports these releases, maps use the closest available 1.21 Winter Drop data and may miss newer terrain or structure changes.',
    ],
  },
  {
    id: '2026-10-08-bedrock-estimates',
    date: '2026-10-08',
    title: 'Clearer Bedrock accuracy warnings',
    items: [
      'Bedrock generation now requires acknowledging that some results remain approximate.',
      'Structure filters unavailable in the selected generator version are disabled.',
    ],
  },
  {
    id: '2026-10-08-pins',
    date: '2026-10-08',
    title: 'Pins',
    items: [
      'Drop your own pins on the map: tap the 📍 button and then the map, or right-click the map.',
      'Pins belong to a saved seed and remember their dimension. Click one for its coords, /tp command and portal coords, or to rename or remove it.',
      'The Pins section in the sidebar lists them all; click one to jump there. They are included in Export/Import.',
    ],
  },
  {
    id: '2026-10-08-bedrock-structures',
    date: '2026-10-08',
    title: 'Real Bedrock structure positions',
    items: [
     "Bedrock maps now place villages, temples, monuments, outposts, mansions, ancient cities, shipwrecks, fortresses, bastions and more where Bedrock does, instead of where Java would.",
     'Bedrock seeds use all 64 bits like the game does, so large numeric seeds now show the right biomes.',
     'Structures still approximate on Bedrock (like strongholds) are marked ≈ in the filters.',
   ],
 },
  {
    id: '2026-10-08-whats-new',
    date: '2026-10-08',
    title: "What's new",
    items: [
      "This list! A dot on the What's new button means something changed since you last looked.",
    ],
  },
  {
    id: '2026-10-08-portal',
    date: '2026-10-08',
    title: 'Nether portal calculator',
    items: [
      'Type Overworld or Nether X/Z in the sidebar to get the matching spot in the other dimension.',
      'Use map center fills it from the map, and Show Overworld / Show Nether jump there.',
      'Clicking a structure offers its Nether (or Overworld) portal coords.',
    ],
  },
  {
    id: '2026-10-08-phones',
    date: '2026-10-08',
    title: 'Works on phones',
    items: [
      'The map fills the screen and the sidebar slides in from the ☰ button.',
      'Bigger buttons and zoom controls for touch.',
    ],
  },
  {
    id: '2026-10-08-surface-biomes',
    date: '2026-10-08',
    title: 'Surface biomes on 1.18+',
    items: [
      'Maps for 1.18 and later show surface biomes instead of cave biomes.',
      'Cave biomes are no longer listed in the biome filter.',
    ],
  },
  {
    id: '2026-10-08-notes-visited',
    date: '2026-10-08',
    title: 'Seed notes and visited structures',
    items: [
      'Saved seeds get a Notes box that saves as you type.',
      'Click a structure to Mark visited; Hide visited removes them from the map.',
    ],
  },
  {
    id: '2026-10-07-local-seeds',
    date: '2026-10-07',
    title: 'Saved seeds stay in your browser',
    items: [
      'Saved seeds are stored in this browser only. Use Export and Import to back them up or move them.',
      'Long sessions use less memory while panning around the map.',
    ],
  },
  {
    id: '2026-10-05-dimensions',
    date: '2026-10-05',
    title: 'Nether and End',
    items: [
      'Pick a dimension to map the Nether or the End, with their structures.',
      'Structure and biome filters are grouped by dimension.',
      'Structures show as themed emoji markers.',
    ],
  },
];

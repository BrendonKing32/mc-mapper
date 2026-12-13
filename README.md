# MC Mapper

Minecraft seed mapper for Cloudflare Workers (static assets). Enter a seed, get a pannable/zoomable Overworld biome map with structure markers, biome and structure filters, and saved seeds stored in your browser.

- **Generation** runs in the browser: [cubiomes](https://github.com/Cubitect/cubiomes) (MIT, vendored in `vendor/cubiomes`) compiled to WASM (`public/wasm/cubiomes.wasm`, committed) and run in two Web Workers (tiles / structures).
- **Offline and installable**: on HTTPS (or localhost), wait for "Available offline" after the first online visit. The app, generator workers, and WASM then work without a connection, and supported browsers can install it from their menu. Storage eviction or clearing site data requires another online visit. Updates download in the background and apply after all MC Mapper tabs are closed; saved seeds remain in browser storage.
- **Saved seeds** live in the browser's `localStorage` (`src/storage.ts`). There is no server, so nobody else can see or change them, but they don't sync between browsers or devices. Use **Export** to download them as JSON and **Import** to load that file elsewhere. If the browser refuses to save (storage full, disabled, private mode), the sidebar shows the reason.
- **Seed browser**: search names, seed values and tags; add comma-separated tags and an optional personal rating (1–5); sort by name or rating; and select seeds to compare their saved details side by side. Tags and ratings are included in exported collections, along with notes, visits and pins, so share files only when comfortable sharing those details. Import merges exports by record ID and leaves existing records unchanged.
- **Notes and visited structures** belong to a saved seed: once the seed on the map is saved, the sidebar's **Notes** box saves as you type, and clicking a structure lets you **Mark visited** (shown with a green check; **Hide visited** removes them from the map). They are included in Export/Import.
- **Pins and routes** belong to a saved seed: tap the map's 📍 button then the map (or right-click) to drop a named pin. The **Pins** list can jump to a pin, copy its X/Z coordinates, and change its color. Create a route in the current dimension, then use `+` on pins to add them in order; reorder or remove stops in the route list. The selected route is drawn on the map in its dimension. Pins and routes are included in Export/Import.
- **Dimension navigation** remembers the center and zoom independently for each dimension of the current generated world while the page is open. Pin and portal jumps center on their requested destination; switching to another world resets the remembered views.
- **Nether portal calculator**: type Overworld or Nether X/Z in the sidebar to get the matching spot in the other dimension (X/Z ÷ 8, rounded down like the game; Y unchanged). **Use map center** fills it from the map, and **Show Overworld / Show Nether** jump the map there. Clicking a structure also offers **Nether portal coords** (or **Overworld portal coords** for Nether structures).
- **Map utilities**: navigate to X/Z with Go, toggle the adaptive grid or 16-block chunk borders (shown when zoomed in), and measure horizontal distance between two map points. The scale bar follows zoom. Visible counts sample loaded biome tiles rather than counting biome regions; structure counts cover enabled, non-hidden markers in the viewport, with up to 4,096 results per type per query. They can be incomplete while loading or at wide zooms, and generator approximations still apply.
- **What's new**: the sidebar's **What's new** button lists recent changes from `src/data/changelog.ts`, with a dot when there's something you haven't seen (remembered in `localStorage`). First-time visitors start caught up. When shipping something users will notice, add an entry at the top of that file with a new, unique `id`.
- **Seed input**: numbers (64-bit signed, both editions) or text (hashed with Java `String.hashCode`, like the game).
- **Share links**: the address updates with the current map center, zoom, structure and biome filters, and large-biome setting. Use **Copy link** to share the view; opening it restores those settings.
- **Compare editions**: compare one structure's Java and Bedrock predictions side by side for the generated seed, chosen versions, and a square extending 1,600 blocks from the map center. This is a snapshot, not a pairing of structures; select versions explicitly and rerun after moving. The structure's dimension is used regardless of the current map dimension.
- **Filters**: search structure and biome names, use the selection shortcuts, and star items to find them with **Favorites only**. Shortcuts affect the full list, not just search results; All available excludes structures unavailable in the generated version. Favorites are stored in this browser only and are not included in share links or seed exports. Clearing biomes removes highlighting.

## Develop
```
npm install
npm run dev             # dev server
npm test
npm run build && npm run preview
```
Offline caching is enabled in the production build, not the Vite development server.

## Deploy
```
npm run deploy          # wrangler deploy (builds first, then uploads dist/ as Worker static assets)
```
It's a static site served from Workers static assets (`wrangler.toml`): no Worker script, database or bindings to set up. With Cloudflare Workers Builds connected to the repo, set the **build command** to `npm run build` (Workers Builds ignores `[build]` in `wrangler.toml`, and without it `dist/` doesn't exist), set the **production branch** to `main`, and keep the default deploy commands (`npx wrangler deploy` for `main`, `npx wrangler preview` for other branches; the latter needs the `[previews]` block in `wrangler.toml`).

## Rebuild the WASM
`npm run wasm` (downloads wasi-sdk for macOS or Linux, ARM64 or x86-64, into `.cache/`; no Emscripten needed). Set `WASI_SDK_PATH` to use an existing SDK. Wrapper: `wasm/wrapper.c`.

The vendored MIT-licensed generator is pinned to [xpple/cubiomes at `c469489`](https://github.com/xpple/cubiomes/commit/c46948910da94c7a1cd4747ac1db78474dc1a531), an active Cubiomes fork that includes versioned Java 26.2–26.4 biome data and abandoned-camp placement. Compatibility enum slots keep existing generator ids stable while adding the new versions. Cubiomes models Minecraft generation but is not the game runtime; terrain-dependent details and structure positions can differ in-game. The map displays surface biomes only, so sulfur caves and ice caves are not rendered. Bedrock 26.52 continues to use Java 26.1.2 generation as an explicit approximation; its separate approximations listed above still apply. The committed WASM must be rebuilt whenever the vendor sources or wrapper change.

## Bedrock
cubiomes only implements **Java** generation; `wasm/wrapper.c` adds Bedrock on top of it:
- **Overworld biomes** use the matching Java generator with the full 64-bit seed: since 1.18 the two editions generate the same biomes for the same seed.
- **Structures** use Bedrock's own placement: a Mersenne Twister seeded per region from the low 32 bits of the seed, with Bedrock's salts and spacing, and a biome check at the structure's own chunk. Constants follow the open-source Bedrock finders [SeedFinder](https://github.com/zebedelu/SeedFinder) and [MCBE-seedcracker](https://github.com/Alist2930/MCBE-seedcracker), which agree on them. `tests/bedrock.test.ts` checks villages against positions confirmed in a real Bedrock world. Trail ruins and trial chambers use Java's placement, as Bedrock does.
- **Still approximate**: spawn, strongholds, desert wells and End gateways/islands (no Bedrock data, so they show Java's positions; marked ≈ in the filters), Nether and End biomes (generated from the low 32 bits of the seed, which is what Bedrock uses, but the editions' generators differ there), and which Nether regions get a fortress or a bastion (Bedrock's 1-in-3 / 2-in-3 split, but the draw that decides it is inferred).

Java 26.2, 26.3 and 26.4 use their versioned Cubiomes generators. Dappled Forest appears in Java 26.3+ maps; Abandoned Camp markers are available from 26.3. Sulfur and ice caves are underground biomes and are not shown by this surface-only map. Bedrock 26.52 remains an explicit approximation using Java 26.1.2 generation. The old Java `1.21 (Winter Drop)` label in saved seeds and links maps to `1.21.4`; the legacy Bedrock `1.21+` option keeps its original 1.21.4-era generator.

Bedrock generation requires acknowledging that some results remain approximate. The map and selected structure details keep this warning visible, and structures unavailable in the selected generator version are disabled in the filters.
Structure confidence descriptions identify the evidence or limitations, not a probability: only a village fixture has been checked in-game; modelled results are not guaranteed. Comparison also requires acknowledging the Bedrock warning, and both editions' results should be verified in-game.

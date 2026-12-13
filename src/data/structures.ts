// `type` is a stable public structure ID translated to cubiomes' enum in the WASM wrapper.
// 100 = strongholds (handled specially).
// `dim` is the dimension the structure generates in (0 = Overworld, -1 = Nether, 1 = End); defaults to 0.
// `bedrockApprox`: no Bedrock placement data, so Bedrock maps show where Java would put it.
export type StructureDef = {
  type: number; key: string; name: string; icon: string; color: string;
  dim?: -1 | 0 | 1; minMc?: number; bedrockApprox?: true;
};
export const STRUCTURES: StructureDef[] = [
  { type: 5, key: 'village', name: 'Village', icon: '🏘️', color: '#c97b2a' },
  { type: 10, key: 'outpost', name: 'Pillager Outpost', icon: '🏴', color: '#7a3b3b', minMc: 17 },
  { type: 9, key: 'mansion', name: 'Woodland Mansion', icon: '🏚️', color: '#5b3a1e', minMc: 14 },
  { type: 8, key: 'monument', name: 'Ocean Monument', icon: '🔱', color: '#2aa9c9', minMc: 11 },
  { type: 100, key: 'stronghold', name: 'Stronghold', icon: '🏰', color: '#444', bedrockApprox: true },
  { type: 13, key: 'ancient_city', name: 'Ancient City', icon: '💀', color: '#1a5260', minMc: 23 },
  { type: 24, key: 'trial_chambers', name: 'Trial Chambers', icon: '⚔️', color: '#b8742a', minMc: 26 },
  { type: 23, key: 'trail_ruins', name: 'Trail Ruins', icon: '🏺', color: '#9a7b4f', minMc: 25 },
  { type: 26, key: 'abandoned_camp', name: 'Abandoned Camp', icon: '⛺', color: '#a76b3f', minMc: 40 },
  { type: 1, key: 'desert_pyramid', name: 'Desert Pyramid', icon: '🔺', color: '#d9b64a' },
  { type: 2, key: 'jungle_temple', name: 'Jungle Temple', icon: '🛕', color: '#3d8a3d' },
  { type: 3, key: 'swamp_hut', name: 'Swamp Hut', icon: '🧙', color: '#4d6b3a' },
  { type: 4, key: 'igloo', name: 'Igloo', icon: '🧊', color: '#9ad' },
  { type: 18, key: 'fortress', name: 'Nether Fortress', icon: '🔥', color: '#9a2a2a', dim: -1 },
  { type: 19, key: 'bastion', name: 'Bastion Remnant', icon: '🐷', color: '#4a3b2a', dim: -1, minMc: 19 },
  { type: 11, key: 'ruined_portal', name: 'Ruined Portal', icon: '🌀', color: '#8a2be2', minMc: 19 },
  { type: 12, key: 'ruined_portal_n', name: 'Ruined Portal (Nether)', icon: '🌀', color: '#b06bff', dim: -1, minMc: 19 },
  { type: 7, key: 'shipwreck', name: 'Shipwreck', icon: '🚢', color: '#6b4b2a', minMc: 16 },
  { type: 6, key: 'ocean_ruin', name: 'Ocean Ruin', icon: '🐚', color: '#4a7a8a', minMc: 16 },
  { type: 14, key: 'treasure', name: 'Buried Treasure', icon: '💰', color: '#d4af37', minMc: 16 },
  { type: 15, key: 'mineshaft', name: 'Mineshaft', icon: '⛏️', color: '#777' },
  { type: 16, key: 'desert_well', name: 'Desert Well', icon: '💧', color: '#6aa', minMc: 16, bedrockApprox: true },
  { type: 20, key: 'end_city', name: 'End City', icon: '🏙️', color: '#c9a876', dim: 1, minMc: 12 },
  { type: 21, key: 'end_gateway', name: 'End Gateway', icon: '🌌', color: '#2bd9c4', dim: 1, minMc: 16, bedrockApprox: true },
  { type: 22, key: 'end_island', name: 'End Island', icon: '🏝️', color: '#f0f0ff', dim: 1, minMc: 16, bedrockApprox: true },
];

export const isStructureAvailable = (structure: StructureDef, mc: number) => mc >= (structure.minMc ?? 0);

export function structureConfidence(structure: StructureDef, edition: 'java' | 'bedrock', approximateVersion = false) {
  const versionNote = approximateVersion ? ' This release uses an older generator; newer changes are not represented.' : '';
  if (edition === 'java')
    return { level: 'Modelled', detail: 'Java generator prediction; not a guarantee of in-game placement.' + versionNote };
  if (structure.bedrockApprox)
    return { level: 'Approximate', detail: 'Java positions are used because Bedrock placement data is unavailable.' + versionNote };
  if (structure.key === 'fortress' || structure.key === 'bastion')
    return { level: 'Inferred', detail: 'Bedrock placement is modelled, but the fortress/bastion selection is inferred and unverified in-game.' + versionNote };
  if (structure.key === 'end_city' || structure.key === 'ruined_portal_n')
    return { level: 'Approximate', detail: 'Bedrock placement is modelled using approximate dimension generation.' + versionNote };
  if (structure.key === 'village')
    return { level: 'Tested example', detail: 'Bedrock placement matches an in-game village fixture; other seeds and versions are not guaranteed.' + versionNote };
  if (structure.key === 'trail_ruins' || structure.key === 'trial_chambers')
    return { level: 'Modelled', detail: 'Java placement is used for this Bedrock structure; in-game results are not guaranteed.' + versionNote };
  return { level: 'Modelled', detail: 'Bedrock placement and biome checks are modelled; in-game results are not guaranteed.' + versionNote };
}

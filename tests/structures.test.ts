import { describe, expect, it } from 'vitest';
import { isStructureAvailable, structureConfidence, STRUCTURES } from '../src/data/structures';
import { versionsFor } from '../src/data/versions';

describe('structure version availability', () => {
  it('gates structures until the selected generator version supports them', () => {
    const monument = STRUCTURES.find((s) => s.key === 'monument')!;
    const mansion = STRUCTURES.find((s) => s.key === 'mansion')!;
    const outpost = STRUCTURES.find((s) => s.key === 'outpost')!;
    const ancientCity = STRUCTURES.find((s) => s.key === 'ancient_city')!;
    const endCity = STRUCTURES.find((s) => s.key === 'end_city')!;
    const oceanRuin = STRUCTURES.find((s) => s.key === 'ocean_ruin')!;
    const shipwreck = STRUCTURES.find((s) => s.key === 'shipwreck')!;
    const treasure = STRUCTURES.find((s) => s.key === 'treasure')!;
    const desertWell = STRUCTURES.find((s) => s.key === 'desert_well')!;
    const endGateway = STRUCTURES.find((s) => s.key === 'end_gateway')!;
    const endIsland = STRUCTURES.find((s) => s.key === 'end_island')!;
    const ruinedPortal = STRUCTURES.find((s) => s.key === 'ruined_portal')!;
    const netherRuinedPortal = STRUCTURES.find((s) => s.key === 'ruined_portal_n')!;
    const bastion = STRUCTURES.find((s) => s.key === 'bastion')!;
    const trailRuins = STRUCTURES.find((s) => s.key === 'trail_ruins')!;
    const trialChambers = STRUCTURES.find((s) => s.key === 'trial_chambers')!;
    const abandonedCamp = STRUCTURES.find((s) => s.key === 'abandoned_camp')!;

    expect(isStructureAvailable(monument, 10)).toBe(false);
    expect(isStructureAvailable(monument, 11)).toBe(true);
    expect(isStructureAvailable(mansion, 13)).toBe(false);
    expect(isStructureAvailable(mansion, 14)).toBe(true);
    expect(isStructureAvailable(outpost, 16)).toBe(false);
    expect(isStructureAvailable(outpost, 17)).toBe(true);
    expect(isStructureAvailable(endCity, 11)).toBe(false);
    expect(isStructureAvailable(endCity, 12)).toBe(true);
    for (const structure of [oceanRuin, shipwreck, treasure, desertWell, endGateway, endIsland]) {
      expect(isStructureAvailable(structure, 15)).toBe(false);
      expect(isStructureAvailable(structure, 16)).toBe(true);
    }
    for (const structure of [ruinedPortal, netherRuinedPortal, bastion]) {
      expect(isStructureAvailable(structure, 18)).toBe(false);
      expect(isStructureAvailable(structure, 19)).toBe(true);
    }
    expect(isStructureAvailable(ancientCity, 22)).toBe(false);
    expect(isStructureAvailable(ancientCity, 23)).toBe(true);
    expect(isStructureAvailable(trailRuins, 24)).toBe(false);
    expect(isStructureAvailable(trailRuins, 25)).toBe(true);
    expect(isStructureAvailable(trialChambers, 25)).toBe(false);
    expect(isStructureAvailable(trialChambers, 26)).toBe(true);
    expect(isStructureAvailable(abandonedCamp, 39)).toBe(false);
    expect(isStructureAvailable(abandonedCamp, 40)).toBe(true);
  });

  describe('structure confidence', () => {
    const find = (key: string) => STRUCTURES.find((s) => s.key === key)!;
    it('distinguishes the in-game village fixture from unverified models and Java fallbacks', () => {
      expect(structureConfidence(find('village'), 'bedrock').level).toBe('Tested example');
      expect(structureConfidence(find('monument'), 'bedrock').level).toBe('Modelled');
      expect(structureConfidence(find('stronghold'), 'bedrock').detail).toContain('Java positions');
      expect(structureConfidence(find('fortress'), 'bedrock').detail).toContain('inferred');
      expect(structureConfidence(find('end_city'), 'bedrock').detail).toContain('approximate');
      expect(structureConfidence(find('village'), 'java').level).toBe('Modelled');
    });
    it('retains the version approximation for either edition', () => {
      for (const edition of ['java', 'bedrock'] as const)
        expect(structureConfidence(find('village'), edition, true).detail).toContain('older generator');
    });
  });

  it('keeps abandoned camp comparison unavailable for the approximate Bedrock generator', () => {
    const camp = STRUCTURES.find((s) => s.key === 'abandoned_camp')!;
    const java = versionsFor('java').find((v) => v.label === '26.3')!;
    const bedrock = versionsFor('bedrock').find((v) => v.label === '26.52')!;
    expect(isStructureAvailable(camp, java.mc)).toBe(true);
    expect(isStructureAvailable(camp, bedrock.mc)).toBe(false);
    expect(structureConfidence(camp, 'java', !!java.approximate).detail).not.toContain('older generator');
    expect(structureConfidence(camp, 'bedrock', !!bedrock.approximate).detail).toContain('older generator');
  });

  it('keeps structures without an introduction limit available', () => {
    const village = STRUCTURES.find((s) => s.key === 'village')!;
    expect(isStructureAvailable(village, 10)).toBe(true);
  });
});

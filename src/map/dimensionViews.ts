import type { Dimension } from '../storage';
import type { View } from './view';

/** Camera positions for the current generated world, kept only for this page session. */
export class DimensionViews {
  private world: string | null = null;
  private views: Partial<Record<Dimension, View>> = {};

  changeWorld(world: string) {
    if (this.world !== world) {
      this.world = world;
      this.views = {};
    }
  }

  remember(dimension: Dimension, view: View | null) {
    if (view) this.views[dimension] = { ...view };
  }

  target(dimension: Dimension, at: { x: number; z: number } | null, sharedView?: View): View | null {
    if (sharedView) return { ...sharedView };
    const view = this.views[dimension];
    if (at) return { cx: at.x, cz: at.z, zoom: view?.zoom ?? 1 / 4 };
    return view ? { ...view } : null;
  }
}

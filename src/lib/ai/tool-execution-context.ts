import type { AnalysisRow } from "./analytics/contracts";
import type { ActivityPanelImage } from "../local-data/activity-visuals";

export class TrainerToolExecutionContext {
  readonly analysisResults = new Map<string, AnalysisRow[]>();
  readonly activityImages = new Map<number, ActivityPanelImage[]>();
  private disposed = false;

  retainActivityImages(index: number, images: ActivityPanelImage[]): boolean {
    if (this.disposed || this.activityImages.has(index)) {
      for (const image of images) image.bytes.fill(0);
      return false;
    }
    this.activityImages.set(index, images);
    return true;
  }

  dispose(): void {
    this.analysisResults.clear();
    this.disposed = true;
    for (const images of this.activityImages.values()) {
      for (const image of images) image.bytes.fill(0);
    }
    this.activityImages.clear();
  }
}

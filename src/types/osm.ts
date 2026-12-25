export type OsmStageState = "idle" | "loading" | "ready" | "error"

export interface OsmStageLoadStatus {
  /** Status of the initial 1 km stage. */
  firstStage: OsmStageState
  /** Status of the complete staged loading pipeline. */
  state: OsmStageState
  completedRadiusKm: number
}

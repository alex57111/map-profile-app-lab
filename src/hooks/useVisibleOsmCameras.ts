import { useEffect, useRef, useState } from "react"
import type { Coords } from "../types/geo"
import {
  updateOsmCameraVisibility,
  type OsmCameraPoint,
  type OsmCameraVisibilityState,
} from "../engines/osmCameraVisibility"

const EMPTY_STATE: OsmCameraVisibilityState = { approached: new Set(), passed: new Set() }

// GPS quality gate is applied by the caller: null means no new trusted movement.
// Keep the last confirmed visible set while GPS is temporarily unavailable.
export function useVisibleOsmCameras<T extends OsmCameraPoint>(
  cameras: T[],
  position: Coords | null,
): T[] {
  const stateRef = useRef<OsmCameraVisibilityState>(EMPTY_STATE)
  const [visible, setVisible] = useState<T[]>([])

  useEffect(() => {
    if (!position) return

    const result = updateOsmCameraVisibility(cameras, position, stateRef.current)
    stateRef.current = result.state
    setVisible(result.visible)
  }, [cameras, position?.lat, position?.lng])

  return visible
}

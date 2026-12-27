"""OBS control endpoints. The application owns the live bridge."""
from fastapi import APIRouter, Query

from core_engine.obs_bridge import OBSAutoBridge


def create_obs_router(bridge: OBSAutoBridge) -> APIRouter:
    router = APIRouter(prefix="/api/obs")

    @router.get("/status")
    def get_obs_status():
        """Returns OBS WebSocket connection status and available sources."""
        return bridge.get_status()

    @router.post("/source")
    def set_obs_source(source: str = Query(..., description="Target source name")):
        """Switches the OBS source to be captured and analyzed."""
        bridge.set_target_source(source)
        return {"success": True, "target_source": source}

    return router

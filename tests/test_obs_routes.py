"""Verify the OBS routes on the assembled application."""
import unittest

from tests.server_fixture import isolated_server


class ObsRoutes(unittest.TestCase):
    def test_status_and_source(self):
        with isolated_server() as (server, client, _):
            # FastAPI versions may inline router routes or retain a nested router.
            def endpoints(router):
                for route in router.routes:
                    if hasattr(route, "original_router"):
                        yield from endpoints(route.original_router)
                    else:
                        for method in getattr(route, "methods", ()) or ():
                            yield method, route.path

            registered = list(endpoints(server.app))
            self.assertEqual(registered.count(("GET", "/api/obs/status")), 1)
            self.assertEqual(registered.count(("POST", "/api/obs/source")), 1)
            bridge = server.obs_bridge
            bridge.get_status.return_value = {"connected": True, "sources": ["Video"]}
            self.assertEqual(client.get("/api/obs/status").json(), bridge.get_status.return_value)
            bridge.get_status.assert_called_once_with()
            self.assertEqual(client.post("/api/obs/source").status_code, 422)
            bridge.set_target_source.assert_not_called()
            reply = client.post("/api/obs/source", params={"source": "Video"})
            self.assertEqual(reply.json(), {"success": True, "target_source": "Video"})
            bridge.set_target_source.assert_called_once_with("Video")

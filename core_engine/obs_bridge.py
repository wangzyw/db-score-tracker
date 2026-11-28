#!/usr/bin/env python3
"""
OBS Studio 原生 WebSocket 后台自动联动桥接器
在后台静默运行，无需用户在终端敲命令。
自动检测本地 OBS 是否运行，一旦连上便自动抽帧驱动 LiveStreamTracker。
"""

import os
import json
import threading
import time
import base64
import logging
import cv2
import numpy as np
from typing import Optional, List, Dict, Any

try:
    import obsws_python as obs
    OBSWS_AVAILABLE = True
except ImportError:
    OBSWS_AVAILABLE = False

logger = logging.getLogger("OBSBridge")


def _get_default_obs_password() -> str:
    """自动读取 macOS OBS WebSocket 配置文件中的密码"""
    cfg_path = os.path.expanduser("~/Library/Application Support/obs-studio/plugin_config/obs-websocket/config.json")
    if os.path.exists(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data.get("server_password", "")
        except Exception:
            pass
    return ""


class OBSAutoBridge:
    def __init__(self, tracker, host: str = "localhost", port: int = 4455, password: Optional[str] = None, interval: float = 1.5):
        self.tracker = tracker
        self.host = host
        self.port = port
        self.password = password if password is not None else _get_default_obs_password()
        self.interval = interval

        self.client: Optional[Any] = None
        self.is_connected = False
        self.is_running = True
        self.target_source: Optional[str] = None
        self.available_sources: List[str] = []
        self.last_capture_time = 0.0
        self.last_error = ""

        self._thread = threading.Thread(target=self._loop, daemon=True, name="OBS-Bridge-Daemon")
        self._thread.start()

    def set_target_source(self, source_name: Optional[str]):
        """设置要抽检分析的特定游戏图层/源（例如'视频采集设备'或'Infinitas'）"""
        self.target_source = source_name

    def get_status(self) -> Dict[str, Any]:
        """返回当前的连接状态及可用图层"""
        return {
            "supported": OBSWS_AVAILABLE,
            "connected": self.is_connected,
            "host": f"{self.host}:{self.port}",
            "target_source": self.target_source,
            "available_sources": self.available_sources,
            "last_error": self.last_error,
            "is_running": self.is_running
        }

    def _try_connect(self) -> bool:
        if not OBSWS_AVAILABLE:
            self.last_error = "未安装 obsws-python 模块"
            return False
        try:
            self.client = obs.ReqClient(host=self.host, port=self.port, password=self.password, timeout=3)
            v = self.client.get_version()
            self.is_connected = True
            self.last_error = ""
            self._refresh_sources()
            return True
        except Exception as e:
            self.client = None
            self.is_connected = False
            self.last_error = str(e)
            return False

    def _refresh_sources(self):
        if not self.client:
            return
        try:
            # 获取当前场景及场景内图层
            scene_info = self.client.get_current_program_scene()
            scene_name = scene_info.current_program_scene_name
            items = self.client.get_scene_item_list(name=scene_name)
            sources = [scene_name]
            for it in getattr(items, 'scene_items', []):
                s_name = it.get('sourceName') if isinstance(it, dict) else getattr(it, 'source_name', None)
                if s_name and s_name not in sources:
                    sources.append(s_name)
            self.available_sources = sources
            if not self.target_source:
                self.target_source = scene_name
        except Exception:
            pass

    def _loop(self):
        """后台静默守护循环：自动重连并定期取帧识别"""
        while self.is_running:
            if not self.is_connected:
                success = self._try_connect()
                if not success:
                    time.sleep(15.0)  # 未开启 OBS WebSocket 时每 15 秒安静探测一次
                    continue

            # 抓取帧并送往状态机
            start_t = time.time()
            try:
                if not self.target_source:
                    self._refresh_sources()

                source_to_capture = self.target_source or "Scene"
                resp = self.client.get_source_screenshot(
                    name=source_to_capture,
                    image_format="jpeg",
                    image_width=1920,
                    image_height=1080,
                    image_compression_quality=80
                )
                data_str = resp.image_data
                if data_str.startswith("data:image"):
                    data_str = data_str.split(",", 1)[1]
                
                img_bytes = base64.b64decode(data_str)
                arr = np.frombuffer(img_bytes, dtype=np.uint8)
                frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)

                if frame is not None:
                    self.tracker.process_frame(frame)
                    self.last_capture_time = time.time()
            except Exception as e:
                # 若连接断开（例如 OBS 关闭）
                err_str = str(e).lower()
                if "connection" in err_str or "disconnect" in err_str or "closed" in err_str:
                    self.is_connected = False
                    self.client = None
                    self.last_error = "OBS 连接已断开"
                    time.sleep(3.0)
                    continue

            elapsed = time.time() - start_t
            sleep_t = max(0.2, self.interval - elapsed)
            time.sleep(sleep_t)

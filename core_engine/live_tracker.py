import time
import re
import cv2
import sqlite3
import threading
import numpy as np
from typing import Dict, Any, Optional, Callable
from core_engine.iidx_parser import IIDXParser, ParseResult
from stream_detect import (
    detect_screen_type,
    SCREEN_DECIDE,
    SCREEN_PLAY,
    SCREEN_RESULT,
    SCREEN_OTHER,
    extract_decide_all,
    play_songtitle,
    play_artist,
    play_diffculty,
    play_level,
    play_has_target_graph,
    play_gauge,
    play_gaugepercent,
    play_exscore,
    extract_play_detail_all,
    extract_result_song_all,
    result_gauge,
    result_gauge_option,
    extract_result_detail_all,
)
from stream_detect.play.play_gauge import play_cleartype_from_gauge
from stream_detect.result.result_detail import calculate_djlevel, RESULT_CENTER_BANNER
from stream_detect.ocr import get_text_from_obs_or_crop


def _is_black_transition(img: np.ndarray) -> bool:
    """Detects 1-2s black fade-out frames between PLAY / shutter / RESULT (version-agnostic)."""
    try:
        small = cv2.resize(img, (160, 90), interpolation=cv2.INTER_AREA)
        hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
        return float(hsv[:, :, 2].mean()) < 22.0
    except Exception:
        return False


def _resolve_result_battle_mode(
    option: Dict[str, Any],
    previous_type: Optional[str],
    previous_confirmed: bool,
    previous_mirror_type: Optional[str] = None,
) -> Optional[tuple[str, str]]:
    if previous_confirmed and previous_type in ("DP", "DBR", "DBM"):
        mirror_type = previous_mirror_type or ("OFF/OFF" if previous_type == "DP" else "RAN/RAN" if previous_type == "DBR" else "OFF/MIR")
        return previous_type, mirror_type

    raw = (option.get("raw_text") or "").strip()
    if option.get("is_battle"):
        battle_type = option.get("battle_type")
        if battle_type in ("DBR", "DBM"):
            return battle_type, option.get("mirror_type") or ("RAN/RAN" if battle_type == "DBR" else "OFF/MIR")
    elif raw and len(raw) >= 3:
        return "DP", "OFF/OFF"
    return None


def _select_result_ex_score(
    result_score: Optional[int],
    result_pgreat: Optional[int],
    result_great: Optional[int],
    play_score: Optional[int],
    play_pgreat: Optional[int],
    play_great: Optional[int],
    max_score: Optional[int],
) -> tuple[Optional[int], Optional[int], Optional[int], Optional[str]]:
    candidates = []
    for source, score, pgreat, great in (
        ("RESULT", result_score, result_pgreat, result_great),
        ("PLAY", play_score, play_pgreat, play_great),
    ):
        if score is None or score <= 0 or (max_score and score > max_score):
            continue
        if source == "RESULT" and (
            pgreat is None or great is None or pgreat * 2 + great != score
        ):
            continue
        if pgreat is not None and great is not None and pgreat * 2 + great != score:
            pgreat = great = None
        candidates.append((score, pgreat, great, source))

    if not candidates:
        return None, None, None, None
    return max(candidates, key=lambda candidate: candidate[0])


def _lock_recent_result_mode(
    battle_type: str,
    mirror_type: str,
    last_result: Optional[Dict[str, Any]],
    song_key: Optional[str],
    now: float,
    last_update_ts: float,
) -> tuple[str, str]:
    if (
        last_result
        and song_key
        and last_result.get("song_key") == song_key
        and now - last_update_ts < 25.0
    ):
        return (
            last_result.get("battle_type") or battle_type,
            last_result.get("mirror_type") or mirror_type,
        )
    return battle_type, mirror_type


def _is_subdigit(short_value: Optional[int], full_value: int) -> bool:
    if short_value is None or full_value < 0:
        return False
    short_text, full_text = str(short_value), str(full_value)
    return full_text.startswith(short_text) or full_text.endswith(short_text)


class LiveState:
    IDLE = "IDLE"           # 选歌界面 / 菜单过渡
    LOADING = "LOADING"     # 进入歌曲 (Screen 1 Splash)
    PLAYING = "PLAYING"     # 歌曲游玩中 (Screen 2 In-game)
    RESULT = "RESULT"       # 结算记录中 (Screen 3 Result / Screen 2 Finish)

class LiveStreamTracker:
    """
    OBS转播状态机与直播识别引擎:
    1. 进入歌曲 (Screen 1): 提取歌名、难度，查询数据库并关联 DBR/DBM 表内难度、历史最佳。
    2. 歌曲游玩中 (Screen 2): 持续展示歌名与表内难度，监测打歌结尾 HUD。
    3. 结算时刻 (Screen 3): 记录最终 EX 分数、各判定细项、真实血量与 True Lamp，并自动持久化入库。
    """
    def __init__(self, db_path: str = "data/iidx_database.sqlite3", persist_local: bool = True):
        self.db_path = db_path
        self.persist_local = persist_local
        self.parser = IIDXParser(db_path)
        
        # 当前状态
        self.state = LiveState.IDLE
        self.current_song: Optional[Dict[str, Any]] = None
        self.last_result: Optional[Dict[str, Any]] = None
        # 从数据库最近一条有效成绩恢复对战模式 (DBR / DBM)，避免服务重启时丢失玩家模式
        self.active_battle_mode: str = "DBR"
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            cur.execute("SELECT battle_type FROM scores WHERE battle_type IN ('DBR', 'DBM') ORDER BY id DESC LIMIT 1")
            r = cur.fetchone()
            if r and r[0]:
                self.active_battle_mode = r[0]
            conn.close()
        except Exception:
            pass
        self.last_saved_score_id: Optional[int] = None
        self.last_update_ts = time.time()
        self.last_result_ts = 0.0
        self.result_instance_counter = 0
        self._decide_candidate_key: Optional[str] = None
        self._decide_candidate_count = 0
        self._decide_candidate_ts = 0.0
        self._other_streak = 0
        self._other_start_ts = 0.0
        self._saw_black_after_play = False
        self._saw_nonblack_after_play = False
        
        # 监听回调与事件历史
        self.listeners = []
        self._cond = threading.Condition()
        self.event_counter = 0
        self.event_history = []

    def register_listener(self, callback: Callable[[Dict[str, Any]], None]):
        self.listeners.append(callback)

    def _emit(self, event_type: str, payload: Dict[str, Any]):
        msg = {
            "id": 0,
            "event": event_type,
            "state": self.state,
            "timestamp": time.time(),
            "data": payload
        }
        with self._cond:
            self.event_counter += 1
            msg["id"] = self.event_counter
            self.event_history.append(msg)
            if len(self.event_history) > 100:
                self.event_history.pop(0)
            self._cond.notify_all()

        for cb in self.listeners:
            try:
                cb(msg)
            except Exception:
                pass

    def wait_next_event(self, since_id: int = 0, timeout: float = 25.0) -> Dict[str, Any]:
        """长轮询获取自 since_id 之后的下一个关键事件 (song_enter / song_result)"""
        start = time.time()
        with self._cond:
            while True:
                for ev in self.event_history:
                    if ev["id"] > since_id and ev["event"] in ["song_enter", "song_result"]:
                        return ev
                
                remaining = timeout - (time.time() - start)
                if remaining <= 0:
                    return {"id": since_id, "event": "timeout"}
                
                self._cond.wait(timeout=min(remaining, 2.0))

    def get_tier_info(self, song_key: str, difficulty: str) -> Dict[str, Any]:
        """查询曲目在 DBR 难易度表 与 DBM 难易度表 中的段位/篇章."""
        res = {"dbr": None, "dbm": None}
        if not song_key:
            return res
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            
            # 1. DBR 难度表
            cur.execute("""
                SELECT d.tier, d.chapter
                FROM dbr_difficulty d
                JOIN charts c ON d.chart_id = c.id
                WHERE d.song_key = ? AND (c.difficulty = ? OR c.difficulty LIKE ?)
                ORDER BY d.id ASC LIMIT 1
            """, (song_key, difficulty, f"{difficulty}%"))
            row = cur.fetchone()
            if row:
                chapter = row[1] if row[1] and row[1] != "未划分" else ""
                tier = row[0] if row[0] and row[0] != "未划分" else ""
                res["dbr"] = f"{chapter} {tier}".strip() or None

            # 2. DBM 难度表
            cur.execute("""
                SELECT d.table_name, d.tier
                FROM dbm_difficulty d
                JOIN charts c ON d.chart_id = c.id
                WHERE d.song_key = ? AND (c.difficulty = ? OR c.difficulty LIKE ?)
                ORDER BY d.id ASC LIMIT 1
            """, (song_key, difficulty, f"{difficulty}%"))
            row = cur.fetchone()
            if row:
                t_name = row[0] if row[0] and row[0] != "未划分" else ""
                tier = row[1] if row[1] and row[1] != "未划分" else ""
                res["dbm"] = f"{t_name} {tier}".strip() or None

            conn.close()
        except Exception:
            pass
        return res

    def get_best_score(self, song_key: str, difficulty: str, user_id: int = 1) -> Optional[Dict[str, Any]]:
        """获取玩家当前曲目的历史最佳成绩与灯."""
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            cur.execute("""
                SELECT score, true_lamp, displayed_lamp, played_at
                FROM scores
                WHERE user_id = ? AND song_key = ? AND difficulty = ?
                ORDER BY score DESC LIMIT 1
            """, (user_id, song_key, difficulty))
            row = cur.fetchone()
            conn.close()
            if row:
                return {
                    "score": row[0],
                    "true_lamp": row[1],
                    "displayed_lamp": row[2],
                    "played_at": row[3]
                }
        except Exception:
            pass
        return None

    def get_chart_info(
        self,
        song_key: str,
        difficulty: str = "ANOTHER",
        style: str = "DP",
        is_battle: bool = True,
    ) -> Dict[str, Any]:
        """查询曲目对应谱面的等级 (☆1~12) 与物量. Battle (DBR/DBM) 模式物量为 2 × SP 物量."""
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            target_style = "SP" if is_battle else style
            cur.execute("""
                SELECT level, notes, max_ex 
                FROM charts 
                WHERE song_key = ? AND (difficulty = ? OR difficulty LIKE ?)
                ORDER BY CASE WHEN style = ? THEN 0 ELSE 1 END, id ASC LIMIT 1
            """, (song_key, difficulty, f"{difficulty}%", target_style))
            row = cur.fetchone()
            conn.close()
            if row and row[0]:
                notes = (row[1] * 2) if (is_battle and row[1]) else row[1]
                max_ex = (notes * 2) if notes else row[2]
                return {"level": row[0], "notes": notes, "max_ex": max_ex}
        except Exception:
            pass
        return {"level": 12, "notes": None, "max_ex": None}

    def process_frame(self, img_or_path: Any, frame_time_str: str = "", save_to_db: bool = True) -> Dict[str, Any]:
        """
        核心帧分析入口：
        根据当前画面类型执行状态转移与数据更新。
        img_or_path: 可以是本地文件路径字符串，也可以是 np.ndarray 图像对象。
        """
        if img_or_path is None:
            return self.get_status()

        if isinstance(img_or_path, str):
            img = cv2.imread(img_or_path)
        else:
            img = img_or_path

        if img is None or img.size == 0:
            return self.get_status()

        now = time.time()

        # 0. 核心原则：先通过目标子区域检测画面类型（DECIDE / PLAY / RESULT / OTHER），绝不盲目全屏 OCR
        screen_type = detect_screen_type(img, side="2P")

        # =========================================================================
        # 1. OTHER 状态 (选歌 / 投币 / 菜单 / 过场 / 重开动画 / 黑屏)
        #    - 歌曲正常打完进结算前必有 1-2s 黑屏过渡 (_saw_black_after_play=True)；
        #      非黑屏过场动画（关门/Retry）则代表中途死血或重开。
        #    - 连续 >= 6 帧 (~12s) 仍未进 RESULT / DECIDE / PLAY 时才触发兜底：
        #      * 见过黑屏过渡 -> 确认打完，保留打歌末帧真实灯（包括 H-CLEAR / EXH-CLEAR）
        #      * 未见过黑屏过渡 -> 判定中途关门未打完，HARD / EXH 强制记 FAILED
        # =========================================================================
        if screen_type == SCREEN_OTHER:
            if self._other_streak == 0:
                self._other_start_ts = now
            self._other_streak += 1
            if self.state == LiveState.PLAYING and self.current_song:
                is_black = _is_black_transition(img)
                if is_black:
                    if not self._saw_nonblack_after_play:
                        self._saw_black_after_play = True
                else:
                    self._saw_nonblack_after_play = True
                elapsed_other = now - self._other_start_ts
                # 宽限期：至少连续 10 秒（或单测离线连喂 >= 6 帧）且当前非黑屏，才触发 PLAY 兜底
                if is_black or (elapsed_other < 10.0 and self._other_streak < 6):
                    return self.get_status()
                cs = self.current_song
                sk = cs.get("song_key")
                pg = cs.get("pgreat")
                gr = cs.get("great")
                ex = (pg * 2 + gr) if (pg is not None and gr is not None) else cs.get("ex_score")
                already_saved = (
                    self.last_result is not None
                    and self.last_result.get("song_key") == sk
                    and (now - self.last_update_ts) < 60.0
                )
                if sk and ex and ex > 50 and not already_saved:
                    b_type = cs.get("battle_type") or self.active_battle_mode or "DBR"
                    is_battle_mode = b_type in ["DBR", "DBM"]
                    diff = cs.get("difficulty", "ANOTHER")
                    chart_info = self.get_chart_info(sk, diff, style="DP", is_battle=is_battle_mode)
                    tot_notes = chart_info.get("notes") or cs.get("notes")
                    play_ct = cs.get("play_clear_type") or "FAILED"
                    if not self._saw_black_after_play and play_ct in ("H-CLEAR", "EXH-CLEAR"):
                        play_ct = "FAILED"
                    bd, pr = cs.get("bad"), cs.get("poor")
                    mc = ((bd or 0) + (pr or 0)) if (bd is not None or pr is not None) else None
                    dj_lvl = calculate_djlevel(ex, tot_notes) or "B"
                    s_rate = round((ex / (tot_notes * 2)) * 100.0, 2) if (tot_notes and tot_notes > 0) else 0.0
                    tiers = self.get_tier_info(sk, diff)
                    fallback_rec = {
                        "title": cs.get("title"),
                        "artist": cs.get("artist", ""),
                        "song_key": sk,
                        "difficulty": diff,
                        "level": cs.get("level") or chart_info.get("level", 12),
                        "dbr_tier": tiers.get("dbr"),
                        "dbm_tier": tiers.get("dbm"),
                        "ex_score": ex,
                        "score_rate": s_rate,
                        "dj_level": dj_lvl,
                        "true_lamp": play_ct,
                        "displayed_lamp": "A-CLEAR" if play_ct in ["E-CLEAR", "A-CLEAR"] else play_ct,
                        "battle_type": b_type,
                        "mirror_type": "RAN/RAN" if b_type == "DBR" else "OFF/MIR",
                        "mirror_desc": f"BATTLE, {'RAN/RAN' if b_type == 'DBR' else 'OFF/MIR'}, A-SCR",
                        "has_ascr": True,
                        "miss_count": mc,
                        "pgreat": pg,
                        "great": gr,
                        "good": cs.get("good"),
                        "bad": bd,
                        "poor": pr,
                        "combo_break": cs.get("combo_break"),
                        "fast": cs.get("fast"),
                        "slow": cs.get("slow"),
                        "played_at": frame_time_str or time.strftime("%Y-%m-%d %H:%M:%S"),
                        "saved_to_db": bool(save_to_db),
                        "is_fallback": True,
                        "score_source": "PLAY_FALLBACK",
                    }
                    self.result_instance_counter += 1
                    fallback_rec["result_instance_id"] = self.result_instance_counter
                    if save_to_db:
                        self._persist_score(fallback_rec)
                    self.last_result = fallback_rec
                    self.last_result_ts = now
                    self._emit("song_result", fallback_rec)

            if self.state != LiveState.IDLE:
                self.state = LiveState.IDLE
                self.current_song = None
                self._other_start_ts = 0.0
                self._saw_black_after_play = False
                self._saw_nonblack_after_play = False
                self.last_update_ts = now
                self._emit("state_idle", {"message": "正在选歌/菜单界面"})
            return self.get_status()

        # 非 OTHER 画面（DECIDE / PLAY / RESULT）立即清零过场计数与黑屏标记
        self._other_streak = 0
        self._other_start_ts = 0.0
        self._saw_black_after_play = False
        self._saw_nonblack_after_play = False

        # =========================================================================
        # 2. DECIDE 状态 (Screen 1 选曲确认 / 进入歌曲大屏)
        # =========================================================================
        if screen_type == SCREEN_DECIDE:
            dec_info = extract_decide_all(img)
            raw_title = dec_info.get("title", "")
            raw_artist = dec_info.get("artist", "")
            diff = dec_info.get("difficulty", "ANOTHER")

            matched = self._match_song_from_title(raw_title, raw_artist)
            if matched:
                if (
                    self._decide_candidate_key == matched["key"]
                    and now - self._decide_candidate_ts <= 12.0
                ):
                    self._decide_candidate_count += 1
                else:
                    self._decide_candidate_key = matched["key"]
                    self._decide_candidate_count = 1
                self._decide_candidate_ts = now
                if self._decide_candidate_count < 2:
                    return self.get_status()

                if self.state != LiveState.LOADING or (self.current_song and self.current_song.get("song_key") != matched["key"]):
                    self.state = LiveState.LOADING
                    song_key = matched["key"]
                    tiers = self.get_tier_info(song_key, diff)
                    best = self.get_best_score(song_key, diff)
                    chart_info = self.get_chart_info(song_key, diff, style="DP")
                    b_type = self.active_battle_mode or "DBM"

                    self.current_song = {
                        "title": matched["title"],
                        "artist": matched["artist"],
                        "difficulty": diff,
                        "level": chart_info["level"],
                        "notes": chart_info["notes"],
                        "song_key": song_key,
                        "dbr_tier": tiers.get("dbr"),
                        "dbm_tier": tiers.get("dbm"),
                        "best": best,
                        "battle_type": b_type,
                        "battle_type_confirmed": False,
                        "enter_time": frame_time_str or time.strftime("%H:%M:%S"),
                        "status": "SONG_ENTERED"
                    }
                    self.last_update_ts = now
                    self._emit("song_enter", self.current_song)
            return self.get_status()

        # =========================================================================
        # 3. PLAY 状态 (Screen 2 游玩打歌中)
        # =========================================================================
        if screen_type == SCREEN_PLAY:
            self.state = LiveState.PLAYING
            self._decide_candidate_key = None
            self._decide_candidate_count = 0
            # 游玩过程中右上角 HUD 是 100% 真实游玩曲目的最高权威，优先更新/修正曲目信息
            hud_t = play_songtitle(img, side="2P")
            hud_art = play_artist(img, side="2P")
            hud_diff = play_diffculty(img, side="2P") or (self.current_song.get("difficulty") if self.current_song else "ANOTHER")
            hud_lvl = play_level(img, side="2P")
            matched = self._match_song_from_title(hud_t, hud_art, difficulty=hud_diff, level=hud_lvl)
            if matched:
                sk = matched["key"]
                if not self.current_song or self.current_song.get("song_key") != sk:
                    tiers = self.get_tier_info(sk, hud_diff)
                    best = self.get_best_score(sk, hud_diff)
                    is_normal_dp = play_has_target_graph(img, side="2P")
                    b_type = "DP" if is_normal_dp else (self.active_battle_mode or "DBR")
                    chart_info = self.get_chart_info(sk, hud_diff, style="DP", is_battle=(not is_normal_dp))
                    lvl = hud_lvl or chart_info["level"]

                    self.current_song = {
                        "title": matched["title"],
                        "artist": matched["artist"],
                        "difficulty": hud_diff,
                        "level": lvl,
                        "notes": chart_info["notes"],
                        "song_key": sk,
                        "dbr_tier": None if is_normal_dp else tiers.get("dbr"),
                        "dbm_tier": None if is_normal_dp else tiers.get("dbm"),
                        "best": best,
                        "battle_type": b_type,
                        "battle_type_confirmed": is_normal_dp,
                        "enter_time": frame_time_str or time.strftime("%H:%M:%S"),
                        "status": "SONG_ENTERED"
                    }
                    self._emit("song_enter", self.current_song)
            elif self.current_song:
                # 校验并提取屏幕上的真实等级（如 LV.12）
                if hud_lvl and self.current_song.get("level") != hud_lvl:
                    self.current_song["level"] = hud_lvl

            # 实时检测画面是否存在柱状图（普通 DP 独有，对战模式为双 BGA 必定没有）
            # 一旦在一首歌中检测到柱状图（普通 DP），整首歌锁定为 DP，绝不在结尾黑屏/闪烁帧翻回 DBR
            is_normal_dp = play_has_target_graph(img, side="2P")
            if is_normal_dp:
                if self.current_song and self.current_song.get("battle_type") != "DP":
                    self.current_song["battle_type"] = "DP"
                    self.current_song["dbr_tier"] = None
                    self.current_song["dbm_tier"] = None
                    self._emit("song_playing", self.current_song)
                if self.current_song:
                    self.current_song["battle_type_confirmed"] = True

            # 提取打歌即时血条类型、血量百分比与 EX 分数
            gp = play_gaugepercent(img)
            g_type = play_gauge(img)
            ex = play_exscore(img)
            details = extract_play_detail_all(img, side="2P")

            if self.current_song:
                max_ex = (self.current_song.get("notes") or 0) * 2
                update_dict = {}
                if gp is not None and 0 <= gp <= 100:
                    update_dict["gauge_pct"] = gp
                    if gp >= 15 or not self.current_song.get("gauge_type"):
                        update_dict["gauge_type"] = g_type
                    active_gt = update_dict.get("gauge_type") or self.current_song.get("gauge_type") or g_type
                    play_ct = play_cleartype_from_gauge(active_gt, gp)
                    if play_ct:
                        update_dict["play_clear_type"] = play_ct
                elif not self.current_song.get("gauge_type"):
                    update_dict["gauge_type"] = g_type

                if ex is not None and (max_ex == 0 or ex <= max_ex):
                    curr_ex = self.current_song.get("ex_score", 0) or 0
                    update_dict["ex_score"] = max(curr_ex, ex)
                for k, v in details.items():
                    if v is not None:
                        update_dict[k] = v
                self.current_song.update(update_dict)
                self.last_update_ts = now
                self._emit("song_playing", self.current_song)
            return self.get_status()

        # =========================================================================
        # 4. RESULT 状态 (Screen 3 结算大屏)
        # =========================================================================
        if screen_type == SCREEN_RESULT:
            prev_b_type = (self.current_song.get("battle_type") if self.current_song else None)
            sd_song = extract_result_song_all(img)
            sd_gauge_opt = result_gauge_option(img, side="2P")
            raw_opt = (sd_gauge_opt.get("raw_text") or "").strip()
            resolved_mode = _resolve_result_battle_mode(
                sd_gauge_opt,
                prev_b_type,
                bool(self.current_song and self.current_song.get("battle_type_confirmed")),
                self.current_song.get("mirror_type") if self.current_song else None,
            )
            if resolved_mode is None:
                return self.get_status()
            b_type, m_type = resolved_mode
            m_desc = raw_opt or (self.current_song.get("mirror_desc") if self.current_song else None) or (
                "普通 DP" if b_type == "DP" else f"BATTLE, {m_type}"
            )
            if self.current_song:
                self.current_song["battle_type"] = b_type
                self.current_song["battle_type_confirmed"] = True
                self.current_song["mirror_type"] = m_type
                self.current_song["mirror_desc"] = m_desc
            is_battle_mode = b_type in ["DBR", "DBM"]

            # 曲名与难度优先继承进入歌曲时的确切判定
            song_title = (self.current_song.get("title") if self.current_song else None) or sd_song.get("title")
            song_key = (self.current_song.get("song_key") if self.current_song else None)
            if not song_key and song_title:
                m_s = self._match_song_from_title(song_title, sd_song.get("artist") or "")
                if m_s:
                    song_key = m_s["key"]
                    song_title = m_s["title"]

            b_type, m_type = _lock_recent_result_mode(
                b_type, m_type, self.last_result, song_key, now, self.last_result_ts
            )
            m_desc = raw_opt or (
                self.last_result.get("mirror_desc") if self.last_result
                and self.last_result.get("song_key") == song_key else None
            ) or m_desc
            if self.current_song and self.current_song.get("song_key") == song_key:
                self.current_song["battle_type"] = b_type
                self.current_song["mirror_type"] = m_type
                self.current_song["mirror_desc"] = m_desc
            is_battle_mode = b_type in ["DBR", "DBM"]
            if sd_gauge_opt.get("is_battle") and is_battle_mode:
                self.active_battle_mode = b_type

            difficulty = (self.current_song.get("difficulty") if self.current_song else None) or sd_song.get("difficulty") or "ANOTHER"

            chart_info = (
                self.get_chart_info(song_key, difficulty, style="DP", is_battle=is_battle_mode)
                if song_key
                else {"level": 12, "notes": sd_song.get("notes"), "max_ex": 0}
            )
            tot_notes = chart_info.get("notes") or sd_song.get("notes")

            sd_detail = extract_result_detail_all(
                img, side="2P", is_battle=is_battle_mode, notes=tot_notes
            )

            r_ex = sd_detail.get("score")
            r_pg = sd_detail.get("pgreat")
            r_gr = sd_detail.get("great")
            r_gd = sd_detail.get("good")
            r_bd = sd_detail.get("bad")
            r_pr = sd_detail.get("poor")
            r_cb = sd_detail.get("combo_break")
            r_fa = sd_detail.get("fast")
            r_sl = sd_detail.get("slow")

            cs = self.current_song or {}
            p_ex = cs.get("ex_score")
            p_pg = cs.get("pgreat")
            p_gr = cs.get("great")
            p_gd = cs.get("good")
            p_bd = cs.get("bad")
            p_pr = cs.get("poor")
            p_cb = cs.get("combo_break")
            p_fa = cs.get("fast")
            p_sl = cs.get("slow")

            # Use the highest bounded score seen in RESULT or PLAY; the live HUD
            # score remains a fallback even when its judge counters are unreadable.
            max_score = (tot_notes * 2) if tot_notes and tot_notes > 0 else None
            ex_score, pgreat, great, score_source = _select_result_ex_score(
                r_ex, r_pg, r_gr, p_ex, p_pg, p_gr, max_score
            )
            if ex_score is None or ex_score <= 50:
                return self.get_status()

            # 单调性防截断：游玩过程中 GOOD/BAD/POOR/CB 只增不减，Result 读数不可能小于 Play 终盘读数
            good = r_gd if (r_gd is not None and (p_gd is None or r_gd >= p_gd)) else p_gd
            bad = r_bd if (r_bd is not None and (p_bd is None or r_bd >= p_bd)) else p_bd
            poor = r_pr if (r_pr is not None and (p_pr is None or r_pr >= p_pr)) else p_pr
            combo_break = r_cb if (r_cb is not None and (p_cb is None or r_cb >= p_cb)) else p_cb

            # 2. 不变量自动校验 FAST + SLOW == GREAT + GOOD（自动修复如 電光 FAST 23 -> 237）
            fast = r_fa if r_fa is not None else p_fa
            slow = r_sl if r_sl is not None else p_sl
            if great is not None and good is not None:
                target_fs = great + good
                if r_fa is not None and r_sl is not None and (r_fa + r_sl == target_fs):
                    fast, slow = r_fa, r_sl
                elif p_fa is not None and p_sl is not None and (p_fa + p_sl == target_fs):
                    fast, slow = p_fa, p_sl
                else:
                    # 若其中一项漏读首位/末位，利用 target_fs - 另一项 精确还原并校验前/后缀一致
                    if slow is not None and 0 <= slow <= target_fs:
                        exp_fa = target_fs - slow
                        if _is_subdigit(fast, exp_fa):
                            fast = exp_fa
                    if fast is not None and 0 <= fast <= target_fs and (slow is None or fast + slow != target_fs):
                        exp_sl = target_fs - fast
                        if _is_subdigit(slow, exp_sl):
                            slow = exp_sl

            if song_title and ex_score:
                self.state = LiveState.RESULT
                displayed_lamp = sd_detail.get("clear_type") or "FAILED"
                play_ct = self.current_song.get("play_clear_type") if self.current_song else None

                # True Lamp 判定优先级：
                # 1. F-COMBO 与显式 FAILED 直接采纳
                # 2. 优先依据 PLAY 结束时的血条颜色与最终血量百分比 (play_clear_type)
                # 3. 若未捕获 PLAY 结尾且机台因 A-SCR 显示 A-CLEAR，则根据 Result 血量图还原 E-CLEAR / H-CLEAR / A-CLEAR
                if displayed_lamp == "F-COMBO":
                    true_lamp = "F-COMBO"
                elif displayed_lamp == "FAILED":
                    true_lamp = "FAILED"
                elif play_ct and play_ct != "FAILED":
                    true_lamp = play_ct
                elif displayed_lamp == "A-CLEAR":
                    # Result 明确过关（非 FAILED），说明最后几颗音符极限拉上了过关线；
                    # 若 PLAY 记录的血条是 easy gauge，过关即 100% 为 E-CLEAR
                    gt_play = (self.current_song.get("gauge_type") or "").lower() if self.current_song else ""
                    if "exhard" in gt_play:
                        true_lamp = "EXH-CLEAR"
                    elif "hard" in gt_play:
                        true_lamp = "H-CLEAR"
                    elif "easy" in gt_play:
                        true_lamp = "E-CLEAR"
                    elif "normal" in gt_play:
                        true_lamp = "CLEAR"
                    else:
                        rg = result_gauge(img, side="2P")
                        if rg.get("is_hard"):
                            true_lamp = "H-CLEAR"
                        elif rg.get("in_red_zone"):
                            true_lamp = "E-CLEAR"
                        else:
                            true_lamp = "A-CLEAR"
                else:
                    true_lamp = displayed_lamp

                tiers = self.get_tier_info(song_key, difficulty)

                # Battle 模式 miss_count 强制等于 bad + poor
                if is_battle_mode:
                    miss_count = (bad or 0) + (poor or 0) if (bad is not None or poor is not None) else None
                else:
                    miss_count = sd_detail.get("miss_count")

                lvl = (self.current_song.get("level") if self.current_song and self.current_song.get("level") else None) or chart_info.get("level", 12)
                dj_level = calculate_djlevel(ex_score, tot_notes) or sd_detail.get("dj_level") or "B"
                score_rate = round((ex_score / (tot_notes * 2)) * 100.0, 2) if (tot_notes and tot_notes > 0) else 0.0

                result_record = {
                    "title": song_title,
                    "artist": sd_song.get("artist") or (self.current_song.get("artist") if self.current_song else ""),
                    "song_key": song_key,
                    "difficulty": difficulty,
                    "level": lvl,
                    "dbr_tier": tiers.get("dbr"),
                    "dbm_tier": tiers.get("dbm"),
                    "ex_score": ex_score,
                    "score_source": score_source,
                    "play_session_id": self.current_song.get("enter_time") if self.current_song else None,
                    "score_rate": score_rate,
                    "dj_level": dj_level,
                    "true_lamp": true_lamp,
                    "displayed_lamp": displayed_lamp,
                    "battle_type": b_type,
                    "mirror_type": m_type,
                    "mirror_desc": m_desc,
                    "has_ascr": True,
                    "miss_count": miss_count,
                    "pgreat": pgreat,
                    "great": great,
                    "good": good,
                    "bad": bad,
                    "poor": poor,
                    "combo_break": combo_break,
                    "fast": fast,
                    "slow": slow,
                    "played_at": frame_time_str or time.strftime("%Y-%m-%d %H:%M:%S"),
                    "saved_to_db": bool(save_to_db),
                }

                is_same_song_anim = (
                    self.last_result is not None and
                    self.last_result.get("song_key") == song_key and
                    (now - self.last_result_ts) < 25.0
                )

                if is_same_song_anim:
                    result_record["result_instance_id"] = self.last_result.get("result_instance_id")
                else:
                    self.result_instance_counter += 1
                    result_record["result_instance_id"] = self.result_instance_counter

                if is_same_song_anim:
                    # 同一局结算画面（数字滚动或判定后出）：就地更新上一条入库记录，杜绝连发多条
                    self.last_result.update({k: v for k, v in result_record.items() if v is not None})
                    if save_to_db and self.last_saved_score_id:
                        self._update_persisted_score(self.last_saved_score_id, self.last_result)
                    self.last_update_ts = now
                    self.last_result_ts = now
                    self._emit("song_result", self.last_result)
                else:
                    if save_to_db:
                        self._persist_score(result_record)
                    self.last_result = result_record
                    self.last_update_ts = now
                    self.last_result_ts = now
                    self._emit("song_result", result_record)

            return self.get_status()

        return self.get_status()

    def _match_song_from_title(
        self,
        raw_title: str,
        raw_artist: str = "",
        difficulty: Optional[str] = None,
        level: Optional[int] = None,
    ) -> Optional[Dict[str, Any]]:
        """从曲名（含 HUD 滚动长曲名局部窗口）与作曲家精准/前缀/模糊关联数据库曲目信息."""
        STOPWORDS = {
            'YOU', 'FOR', 'NOW', 'ALL', 'THE', 'END', 'OUT', 'OFF', 'AND', 'NOT', 
            'ARE', 'CAN', 'WIN', 'LOS', 'TOP', 'MAX', 'MIN', 'NEW', 'OLD', 'ONE', 
            'TWO', 'RED', 'GET', 'SET', 'RUN', 'UP', 'ON', 'IN', 'TO', 'OF', 'IT', 
            'BY', 'IS', 'LEN', 'UEN', 'UAN', 'CREDIT', 'ENTRY', 'SELECT', 'MUSIC',
            'STAGE', 'TIME', 'LIMIT', 'BPM', 'DJ', 'LEVEL', 'JUDGE', 'FAST', 'SLOW'
        }
        if not raw_title or not raw_title.strip():
            return None
        import unicodedata
        t_clean = unicodedata.normalize("NFKC", raw_title).strip()
        t_upper = t_clean.upper()
        if t_upper in STOPWORDS:
            return None

        def _norm(s: str) -> str:
            return re.sub(r"[\s〜～~\-・\.\(\)（）!！\?？'\":：/]+", "", s).upper()

        t_norm = _norm(t_clean)
        art_norm = _norm(raw_artist) if raw_artist else ""

        # 1~2 字符短曲名（如 D / V / X / AA / ZZ / 冥 / 桜 / G2 等）：
        # 必须严格全名匹配，且 1 字符拉丁字母（如 D/V/X）需结合曲师校验避免杂字误触发
        if len(t_clean) < 3:
            try:
                conn = sqlite3.connect(self.db_path)
                cur = conn.cursor()
                cur.execute(
                    """SELECT key, title, artist FROM songs
                       WHERE UPPER(title) = ? OR UPPER(full_title) = ?
                       ORDER BY EXISTS(SELECT 1 FROM charts c WHERE c.song_key = songs.key AND c.in_ac = 1) DESC""",
                    (t_upper, t_upper),
                )
                exact_rows = cur.fetchall()
                conn.close()
                if not exact_rows:
                    return None
                if art_norm and len(art_norm) >= 2:
                    for sk, stitle, sartist in exact_rows:
                        sa_norm = _norm(sartist or "")
                        if sa_norm and (art_norm in sa_norm or sa_norm in art_norm):
                            return {"key": sk, "title": stitle, "artist": sartist}
                # 非纯 1 位 ASCII 字母（如 冥/桜/AA/ZZ/G2）直接返回首个精确匹配
                if not (len(t_clean) == 1 and t_clean.isascii()):
                    return {"key": exact_rows[0][0], "title": exact_rows[0][1], "artist": exact_rows[0][2]}
                return None
            except Exception:
                return None

        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            # 1. 严格全名匹配（同名优先现役 AC 街机版，避免命中旧 DEL/INF 谱）
            cur.execute(
                """SELECT key, title, artist FROM songs
                   WHERE UPPER(title) = ? OR UPPER(full_title) = ?
                   ORDER BY EXISTS(SELECT 1 FROM charts c WHERE c.song_key = songs.key AND c.in_ac = 1) DESC
                   LIMIT 1""",
                (t_upper, t_upper),
            )
            r = cur.fetchone()
            if r:
                conn.close()
                return {"key": r[0], "title": r[1], "artist": r[2]}

            # 2. 前缀/子串/滚动跑马灯匹配（同样优先现役 AC 街机版）
            cur.execute(
                """SELECT s.key, s.title, s.artist,
                          (SELECT c.level FROM charts c WHERE c.song_key = s.key AND c.style = 'SP' AND c.difficulty = ? LIMIT 1) AS sp_lvl
                   FROM songs s
                   ORDER BY EXISTS(SELECT 1 FROM charts c WHERE c.song_key = s.key AND c.in_ac = 1) DESC""",
                (difficulty or "ANOTHER",),
            )
            all_songs = cur.fetchall()
            conn.close()

            if len(t_norm) >= 4:
                for sk, stitle, sartist, sp_lvl in all_songs:
                    st_norm = _norm(stitle)
                    if not st_norm:
                        continue
                    if t_norm == st_norm:
                        return {"key": sk, "title": stitle, "artist": sartist}
                    # 跑马灯循环窗口子串匹配 (例如 'マナChasingAft' 匹配 'ChasingAfterYOU〜夢の欠片〜ft.小林マナ')
                    marquee_norm = st_norm + st_norm
                    if t_norm in marquee_norm:
                        if len(t_norm) >= 7 or (len(t_norm) / len(st_norm) >= 0.45):
                            return {"key": sk, "title": stitle, "artist": sartist}
                        if art_norm and len(art_norm) >= 3 and art_norm in _norm(sartist):
                            return {"key": sk, "title": stitle, "artist": sartist}

            # 3. 模糊匹配 (支持完整标题以及长标题的滚动窗口 + artist 与难度等级交叉校验)
            import difflib
            best_score = 0.0
            best_song = None
            for sk, stitle, sartist, sp_lvl in all_songs:
                st_norm = _norm(stitle)
                if not st_norm:
                    continue
                ratio = difflib.SequenceMatcher(None, t_norm, st_norm).ratio()
                # 若数据库曲名较长（HUD 跑马灯只显示 10~18 字符窗口），计算滑动窗口最高相似度
                if len(st_norm) > len(t_norm) + 3 and len(t_norm) >= 6:
                    marquee = st_norm + st_norm
                    wlen = len(t_norm)
                    win_ratio = max(
                        difflib.SequenceMatcher(None, t_norm, marquee[i:i+wlen]).ratio()
                        for i in range(len(st_norm))
                    )
                    if win_ratio >= 0.80:
                        ratio = max(ratio, win_ratio * 0.95)
                if art_norm and len(art_norm) >= 3 and _norm(sartist):
                    art_ratio = difflib.SequenceMatcher(None, art_norm, _norm(sartist)).ratio()
                    if art_ratio >= 0.70:
                        ratio += 0.12
                # 等级交叉校验：防止 Xb10r (H ☆10) 误漂移到 IXION (H ☆8) 这类同长度相似曲名
                if level is not None and sp_lvl is not None:
                    if sp_lvl == level:
                        ratio += 0.15
                    elif abs(sp_lvl - level) >= 2:
                        ratio -= 0.35
                if ratio > best_score:
                    best_score = ratio
                    best_song = (sk, stitle, sartist)

            if best_song and best_score >= 0.72:
                return {"key": best_song[0], "title": best_song[1], "artist": best_song[2]}
        except Exception:
            pass
        return None

    def _extract_splash_info(self, obs: list, full_txt: str) -> Dict[str, Any]:
        """从 Screen 1 启动大屏提取曲名与难度."""
        res = {"difficulty": "ANOTHER", "level": 10}
        
        # 1. 提取难度徽章
        for d in ["LEGGENDARIA", "ANOTHER", "HYPER", "NORMAL"]:
            if d in full_txt:
                res["difficulty"] = d
                break

        STOPWORDS = {
            'YOU', 'FOR', 'NOW', 'ALL', 'THE', 'END', 'OUT', 'OFF', 'AND', 'NOT', 
            'ARE', 'CAN', 'WIN', 'LOS', 'TOP', 'MAX', 'MIN', 'NEW', 'OLD', 'ONE', 
            'TWO', 'RED', 'GET', 'SET', 'RUN', 'UP', 'ON', 'IN', 'TO', 'OF', 'IT', 
            'BY', 'IS', 'LEN', 'UEN', 'UAN', 'CREDIT', 'ENTRY', 'SELECT', 'MUSIC',
            'STAGE', 'TIME', 'LIMIT', 'BPM', 'DJ', 'LEVEL', 'JUDGE', 'FAST', 'SLOW',
            'THANK', 'INSERT', 'COIN', 'COINS', 'TOTAL', 'RESULT', 'FAILED', 'CLEAR'
        }

        def match_db_song(cur, text: str):
            clean = text.strip()
            clean_up = clean.upper()
            if len(clean) < 4 or clean_up in STOPWORDS:
                return None
            
            # 1. 精确匹配
            cur.execute("SELECT key, title, artist, level FROM songs WHERE UPPER(title) = ? OR UPPER(full_title) = ? LIMIT 1", (clean_up, clean_up))
            r = cur.fetchone()
            if r:
                return r
            
            # 2. 前缀/子串匹配（匹配词长度必须达到曲名长度的 55% 以上，防止三四字通用词匹配到完全无关的长曲名）
            cur.execute("SELECT key, title, artist, level FROM songs WHERE UPPER(title) LIKE ? OR UPPER(full_title) LIKE ? LIMIT 5", (f"%{clean}%", f"%{clean}%"))
            candidates = cur.fetchall()
            for cand in candidates:
                title_len = len(cand[1])
                if title_len > 0 and (len(clean) / title_len >= 0.55):
                    return cand
            return None

        # 2. 优先检查右上角 HUD 标题区 (X > 1450, 30 <= Y <= 120)
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            
            hud_title_candidates = [
                o["text"].strip() for o in obs 
                if o.get("box") and o["box"][0] >= 1450 and 30 <= o["box"][1] <= 120
                and len(o["text"].strip()) >= 3
                and not any(k in o["text"].upper() for k in ["STAGE", "TIME", "LIMIT", "CREDIT", "X50", "OFF", "ON"])
            ]
            for raw_t in hud_title_candidates:
                r = match_db_song(cur, raw_t)
                if not r:
                    words = raw_t.split()
                    if words and len(words[0]) >= 4:
                        r = match_db_song(cur, words[0])
                if not r and len(raw_t) >= 4:
                    import difflib
                    unique_songs = {s['key']: s for s in self.parser.songs_cache}
                    titles = [s['title'] for s in unique_songs.values()]
                    matches = difflib.get_close_matches(raw_t, titles, n=1, cutoff=0.75)
                    if matches:
                        matched_s = next(s for s in unique_songs.values() if s['title'] == matches[0])
                        r = (matched_s['key'], matched_s['title'], matched_s['artist'], matched_s.get('level', 10))
                if r:
                    res["song_key"] = r[0]
                    res["title"] = r[1]
                    res["artist"] = r[2]
                    conn.close()
                    return res
            conn.close()
        except Exception:
            pass

        # 3. 仅在置信度极高 (>= 0.75) 且非 UI 杂字时采纳 _match_song
        matched, conf = self.parser._match_song(obs)
        if matched and matched.get("title") and conf >= 0.75:
            if matched.get("title", "").upper() not in ["SCORE", "JUDGE", "STAGE", "TIME LIMIT", "BPM", "FAST", "SLOW"]:
                res["title"] = matched["title"]
                res["artist"] = matched.get("artist", "")
                res["song_key"] = matched.get("key", "")
                if matched.get("level"):
                    res["level"] = matched["level"]
                return res

        # 4. 检查全局大字 (Splash 屏)
        try:
            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            for o in obs:
                raw_t = o["text"].strip()
                if len(raw_t) < 4 or any(k in raw_t.upper() for k in ["STAGE", "THEME", "GENRE", "BEMANI", "ANOTHER", "HYPER", "CREDIT", "X50"]):
                    continue
                
                r = match_db_song(cur, raw_t)
                if not r:
                    words = raw_t.split()
                    cand = ""
                    for w in words:
                        if w.lower().startswith(('f.', 'ft.', 'feat', 'from', 'finr', 'by')):
                            break
                        cand += (" " if cand else "") + w
                    if len(cand) >= 4:
                        r = match_db_song(cur, cand)

                if r:
                    res["song_key"] = r[0]
                    res["title"] = r[1]
                    res["artist"] = r[2]
                    break
            conn.close()
        except Exception:
            pass

        return res

    def _extract_hud_finish_info(self, obs: list) -> Dict[str, Any]:
        """从打歌结尾 HUD 提取当前实时分数与判定明细."""
        data = {}
        for o in obs:
            t = o["text"].upper()
            m = re.search(r'\b(\d{3,5})\b', t)
            # 兼容 1P 底部记分牌 (X: 420~650, Y > 850) 与 左侧计分区 (X < 300, Y > 800)
            if m and o["box"][1] > 800:
                if (420 <= o["box"][0] <= 650) or (o["box"][0] < 300):
                    val = int(m.group(1))
                    if val > 500:
                        data["ex_score"] = val
            
            m_pg = re.search(r'(?:PG|PO|PQ|PC)[:\s]*(\d+)', t)
            if m_pg: data["pgreat"] = int(m_pg.group(1))
            m_gr = re.search(r'(?:GR|GA|CR)[:\s]*(\d+)', t)
            if m_gr: data["great"] = int(m_gr.group(1))
            m_gd = re.search(r'(?:GD|GO|CO)[:\s]*(\d+)', t)
            if m_gd: data["good"] = int(m_gd.group(1))
            m_bd = re.search(r'(?:BD|BA|BO)[:\s]*(\d+)', t)
            if m_bd: data["bad"] = int(m_bd.group(1))
            m_pr = re.search(r'(?:PR|PO)[:\s]*(\d+)', t)
            if m_pr: data["poor"] = int(m_pr.group(1))
            m_cb = re.search(r'(?:CB|COMBO)[:\s]*(\d+)', t)
            if m_cb: data["combo_break"] = int(m_cb.group(1))
            m_fst = re.search(r'FAST[:\s]*(\d+)', t)
            if m_fst: data["fast"] = int(m_fst.group(1))
            m_slw = re.search(r'SLOW[:\s]*(\d+)', t)
            if m_slw: data["slow"] = int(m_slw.group(1))
            
            # 血量 (屏幕中偏左下方的百分比)
            if o["box"][1] > 750 and 800 < o["box"][0] < 1050:
                m_g = re.search(r'(\d{1,3})%', t)
                if m_g: data["gauge_pct"] = int(m_g.group(1))
            elif o["box"][1] > 200 and 150 < o["box"][0] < 300:
                m_g = re.search(r'(\d{1,3})%', t)
                if m_g: data["gauge_pct"] = int(m_g.group(1))
                
        # 核心保证：若成功读取到 PG 与 GR，数学精确公式计算 EX Score = PG * 2 + GR
        if "pgreat" in data and "great" in data:
            calc_ex = data["pgreat"] * 2 + data["great"]
            if calc_ex > 0:
                data["ex_score"] = calc_ex
                
        return data

    def _persist_score(self, record: Dict[str, Any], user_id: int = 1):
        """将自动识别的结算成绩合并保存至数据库（保留最高 EX 明细 + 最佳灯）."""
        if not self.persist_local:
            return
        try:
            from core_engine.score_upsert import upsert_best_score

            b_type = record.get("battle_type") or self.active_battle_mode or "DBM"
            if b_type not in ["DBR", "DBM"]:
                # 严格边界约束：普通 DP / SP 绝对不存入库！仅记录 BATTLE 模式
                return

            m_type = record.get("mirror_type") or ("OFF/MIR" if b_type == "DBM" else "RAN/RAN")
            m_desc = record.get("mirror_desc") or ("右M (1P OFF / 2P MIR)" if b_type == "DBM" else "DBR (1P/2P RAN)")

            conn = sqlite3.connect(self.db_path)
            cur = conn.cursor()
            self.last_saved_score_id = upsert_best_score(cur, {
                "user_id": user_id,
                "song_key": record.get("song_key"),
                "style": "DP",
                "difficulty": record.get("difficulty", "ANOTHER"),
                "battle_type": b_type,
                "mirror_type": m_type,
                "mirror_desc": m_desc,
                "has_ascr": True,
                "displayed_lamp": record.get("displayed_lamp", "FAILED"),
                "true_lamp": record.get("true_lamp", "FAILED"),
                "clear_lamp": record.get("true_lamp", "FAILED"),
                "dj_level": record.get("dj_level", "B"),
                "score": record.get("ex_score", 0),
                "score_rate": record.get("score_rate", 0.0),
                "miss_count": record.get("miss_count"),
                "pgreat": record.get("pgreat"),
                "great": record.get("great"),
                "good": record.get("good"),
                "bad": record.get("bad"),
                "poor": record.get("poor"),
                "fast": record.get("fast"),
                "slow": record.get("slow"),
                "combo_break": record.get("combo_break"),
                "played_at": record.get("played_at", time.strftime("%Y-%m-%d %H:%M:%S")),
                "image_path": "stream://live",
                "source": "streaming",
            })
            conn.commit()
            conn.close()
        except Exception:
            pass

    def _update_persisted_score(self, score_id: int, record: Dict[str, Any]):
        if not self.persist_local:
            return
        """同一局结算帧续更：同样走最高 EX 明细 + 最佳灯合并逻辑，不覆盖历史更高分或更好灯."""
        self._persist_score(record)

    def get_status(self) -> Dict[str, Any]:
        """返回给前端 OBS Overlay 与看板的完整实时状态."""
        return {
            "state": self.state,
            "current_song": self.current_song,
            "last_result": self.last_result,
            "updated_at": self.last_update_ts
        }

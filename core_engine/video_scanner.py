import os
import re
import cv2
import json
import time
import sqlite3
import subprocess
import numpy as np
import concurrent.futures
from typing import Dict, Any, List, Optional, Callable
import yt_dlp
from core_engine.iidx_parser import IIDXParser, ParseResult

def parse_time_to_seconds(t_str: str) -> float:
    """Parses 'HH:MM:SS' or 'MM:SS' or 'SS' string to seconds."""
    parts = [float(p.strip()) for p in t_str.split(':')]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    elif len(parts) == 2:
        return parts[0] * 60 + parts[1]
    elif len(parts) == 1:
        return parts[0]
    return 0.0

def seconds_to_time_str(secs: float) -> str:
    """Converts seconds float to 'HH:MM:SS'."""
    hh = int(secs // 3600)
    mm = int((secs % 3600) // 60)
    ss = int(secs % 60)
    return f"{hh:02d}:{mm:02d}:{ss:02d}"

class IIDXVideoScanner:
    def __init__(self, db_path: str = "data/iidx_database.sqlite3"):
        self.db_path = db_path
        self.parser = IIDXParser(db_path)

    def extract_youtube_stream_info(self, youtube_url: str, format_id: str = "134") -> Dict[str, Any]:
        """Extracts format fragment metadata for a YouTube VOD / livestream archive."""
        import pickle, os, hashlib
        cache_key = hashlib.md5(f"{youtube_url}_{format_id}".encode()).hexdigest()
        cache_path = f"/tmp/yt_cache_{cache_key}.pkl"
        if os.path.exists(cache_path):
            try:
                with open(cache_path, "rb") as f:
                    return pickle.load(f)
            except Exception:
                pass

        ydl_opts = {
            'quiet': True,
            'no_warnings': True,
        }
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(youtube_url, download=False)
        
        target_format = None
        for f in info.get('formats', []):
            if str(f.get('format_id')) == str(format_id) and f.get('fragments'):
                target_format = f
                break
        
        if not target_format:
            # Fallback to any 360p or 480p format with fragments
            for f in info.get('formats', []):
                if f.get('height') in [360, 480, 720] and f.get('fragments'):
                    target_format = f
                    break
        
        if not target_format or not target_format.get('fragments'):
            raise ValueError(f"Could not find fragmented DASH format '{format_id}' in video.")
        
        res = {
            'title': info.get('title'),
            'duration': info.get('duration', 0),
            'format_id': target_format.get('format_id'),
            'fragments': target_format.get('fragments', []),
            'fragment_duration': info.get('duration', 0) / len(target_format.get('fragments', [1]))
        }
        try:
            with open(cache_path, "wb") as f:
                pickle.dump(res, f)
        except Exception:
            pass
        return res

    def extract_frame_from_fragment(self, fragment_url: str, sec_offset: float = 0.0) -> Optional[np.ndarray]:
        """Fetches 1 frame from a direct fragment URL via ffmpeg in memory."""
        cmd = [
            '/opt/homebrew/bin/ffmpeg', '-y', '-hide_banner', '-loglevel', 'error',
            '-headers', 'User-Agent: Mozilla/5.0\r\n',
        ]
        if sec_offset > 0:
            cmd.extend(['-ss', str(sec_offset)])
        cmd.extend([
            '-i', fragment_url,
            '-vframes', '1',
            '-f', 'image2',
            'pipe:1'
        ])
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=6)
            if not proc.stdout:
                return None
            arr = np.frombuffer(proc.stdout, dtype=np.uint8)
            return cv2.imdecode(arr, cv2.IMREAD_COLOR)
        except Exception:
            return None

    def is_result_screen(self, img: np.ndarray) -> bool:
        """Fast check if the given frame is an IIDX Lightning Model result screen."""
        if img is None:
            return False
        # In Lightning Model, top center has 'STAGE RESULT' or 'RESULT'
        obs = self.parser._run_vision_ocr_subregion(img, rx1=0.20, ry1=0.01, rx2=0.80, ry2=0.20)
        for o in obs:
            t = o['text'].upper()
            if 'RESULT' in t or 'STAGE' in t or 'EXTRA' in t or 'FINAL' in t:
                return True
        return False

    def is_hud_finish_screen(self, img: np.ndarray) -> bool:
        """Detects in-game ending HUD (Screen 2): empty lane, bottom-left SCORE, bottom-right JUDGE, center gauge."""
        if img is None:
            return False
        obs = self.parser._run_vision_ocr_subregion(img, rx1=0.20, ry1=0.70, rx2=0.98, ry2=0.98)
        txt = ' '.join([o['text'].upper() for o in obs])
        return 'SCORE' in txt or any(k in txt for k in ['JUDGE', 'FAST', 'SLOW', 'PG:', 'GR:'])

    def is_splash_screen(self, img: np.ndarray) -> bool:
        """Detects loading splash screen (Screen 1): song title, artist, and difficulty badge."""
        if img is None:
            return False
        obs = self.parser._run_vision_ocr(img)
        txt = ' '.join([o['text'].upper() for o in obs])
        has_stage = any(k in txt for k in ['STAGE', 'THEME SONG', 'GENRE', 'BEMANI SOUND TEAM'])
        has_diff = any(k in txt for k in ['ANOTHER', 'HYPER', 'LEGGENDARIA', 'NORMAL'])
        is_not_select = 'SELECT' not in txt and 'RESULT' not in txt
        return has_stage and has_diff and is_not_select

    def parse_hud_finish_frame(self, img: np.ndarray) -> Dict[str, Any]:
        """Extracts EX score, judges, gauge % and song title from Screen 2 (HUD Finish)."""
        res = {}
        # 1. Top right: Title and Difficulty
        top_obs = self.parser._run_vision_ocr_subregion(img, rx1=0.75, ry1=0.02, rx2=0.99, ry2=0.22)
        top_txt = ' '.join([o['text'] for o in top_obs])
        for diff_candidate in ['LEGGENDARIA', 'ANOTHER', 'HYPER', 'NORMAL']:
            if diff_candidate in top_txt.upper():
                res['difficulty'] = diff_candidate
                break
        
        # 2. Bottom left: SCORE
        score_obs = self.parser._run_vision_ocr_subregion(img, rx1=0.20, ry1=0.78, rx2=0.35, ry2=0.90)
        for o in score_obs:
            m = re.search(r'\b(\d{3,5})\b', o['text'])
            if m:
                res['ex_score'] = int(m.group(1))
                break

        # 3. Bottom center: Gauge percentage (e.g. 8%)
        gauge_obs = self.parser._run_vision_ocr_subregion(img, rx1=0.45, ry1=0.73, rx2=0.55, ry2=0.82)
        for o in gauge_obs:
            m = re.search(r'(\d{1,3})', o['text'])
            if m:
                res['gauge_pct'] = int(m.group(1))
                break

        # 4. Bottom right: Judge stats
        judge_obs = self.parser._run_vision_ocr_subregion(img, rx1=0.78, ry1=0.72, rx2=0.99, ry2=0.95)
        for o in judge_obs:
            t = o['text'].upper()
            m = re.search(r'(?:PG|PO|PQ)[:\s]*(\d+)', t)
            if m: res['pgreat'] = int(m.group(1))
            m = re.search(r'(?:GR|GA)[:\s]*(\d+)', t)
            if m: res['great'] = int(m.group(1))
            m = re.search(r'(?:GD|GO)[:\s]*(\d+)', t)
            if m: res['good'] = int(m.group(1))
            m = re.search(r'(?:BD|BA)[:\s]*(\d+)', t)
            if m: res['bad'] = int(m.group(1))
            m = re.search(r'(?:PR|PO)[:\s]*(\d+)', t)
            if m: res['poor'] = int(m.group(1))
            m = re.search(r'(?:CB|COMBO)[:\s]*(\d+)', t)
            if m: res['combo_break'] = int(m.group(1))
            m = re.search(r'FAST[:\s]*(\d+)', t)
            if m: res['fast'] = int(m.group(1))
            m = re.search(r'SLOW[:\s]*(\d+)', t)
            if m: res['slow'] = int(m.group(1))

        return res

    def scan_youtube_vod_range(
        self,
        youtube_url: str,
        start_time_str: str,
        end_time_str: str,
        progress_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
        max_workers: int = 8
    ) -> List[Dict[str, Any]]:
        """
        Scans a YouTube livestream segment between start_time and end_time,
        detects all result screens, parses scores, and returns deduplicated plays.
        """
        start_sec = parse_time_to_seconds(start_time_str)
        end_sec = parse_time_to_seconds(end_time_str)
        if end_sec <= start_sec:
            raise ValueError("End time must be after start time.")

        if progress_callback:
            progress_callback({
                'status': 'fetching_meta',
                'message': '正在解析录播视频流信息...'
            })

        info = self.extract_youtube_stream_info(youtube_url, format_id="134")
        fragments = info['fragments']
        frag_dur = info['fragment_duration'] or 5.0

        start_sq = max(0, int(start_sec / frag_dur))
        end_sq = min(len(fragments) - 1, int(end_sec / frag_dur))
        total_sq = end_sq - start_sq + 1

        if progress_callback:
            progress_callback({
                'status': 'scanning',
                'total_fragments': total_sq,
                'scanned_fragments': 0,
                'found_plays': 0,
                'message': f'开始并发扫描 {total_sq} 个视频切片 ({start_time_str} ~ {end_time_str})...'
            })

        candidate_frames = []
        completed_count = 0
        lock = concurrent.futures.thread._threads_queues # standard lock

        def check_sq(sq_idx):
            frag = fragments[sq_idx]
            url = frag.get('url')
            t_sec = sq_idx * frag_dur
            
            # 1. Check offset 0.0s
            img0 = self.extract_frame_from_fragment(url, 0.0)
            if img0 is not None and self.is_result_screen(img0):
                return (sq_idx, 0.0, t_sec, img0)
            
            # 2. Check offset 2.5s (in case player skipped in the middle of fragment)
            img1 = self.extract_frame_from_fragment(url, 2.5)
            if img1 is not None and self.is_result_screen(img1):
                return (sq_idx, 2.5, t_sec + 2.5, img1)
            
            return None

        # Execute concurrent frame extraction and result detection
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_sq = {executor.submit(check_sq, sq): sq for sq in range(start_sq, end_sq + 1)}
            for future in concurrent.futures.as_completed(future_to_sq):
                completed_count += 1
                res = future.result()
                if res:
                    candidate_frames.append(res)
                if progress_callback and (completed_count % 15 == 0 or completed_count == total_sq):
                    progress_callback({
                        'status': 'scanning',
                        'total_fragments': total_sq,
                        'scanned_fragments': completed_count,
                        'found_plays': len(candidate_frames),
                        'percent': int(completed_count / total_sq * 70),
                        'message': f'正在扫描视频画面: 已完成 {completed_count}/{total_sq} 片段 (命中 {len(candidate_frames)} 处结算画面)...'
                    })

        # Sort candidate frames by time
        candidate_frames.sort(key=lambda x: x[2])

        if progress_callback:
            progress_callback({
                'status': 'parsing',
                'percent': 75,
                'message': f'正在对命中的 {len(candidate_frames)} 帧结算画面执行高精度成绩解析...'
            })

        # Parse candidate frames and deduplicate plays
        raw_parsed = []
        for idx, (sq, off, t_sec, img) in enumerate(candidate_frames):
            temp_path = f"/tmp/vod_cand_{sq}_{int(off*10)}.png"
            cv2.imwrite(temp_path, img)
            parsed: ParseResult = self.parser.parse_image(temp_path)
            
            # 3-Stage Fallback: If title or score is missing (e.g. skipped too fast in <1s), inspect Screen 2 (HUD Finish)
            if (not parsed.title or not parsed.ex_score) and sq > 0:
                for lookback_sq in [sq - 1, sq - 2]:
                    if lookback_sq < 0: continue
                    prev_url = fragments[lookback_sq].get('url')
                    for prev_off in [2.5, 0.0]:
                        try:
                            prev_img = self.extract_frame_from_fragment(prev_url, prev_off)
                            if prev_img is not None and self.is_hud_finish_screen(prev_img):
                                hud_data = self.parse_hud_finish_frame(prev_img)
                                if hud_data.get('ex_score') and not parsed.ex_score:
                                    parsed.ex_score = hud_data['ex_score']
                                if hud_data.get('difficulty') and (not parsed.difficulty or parsed.difficulty == 'UNKNOWN'):
                                    parsed.difficulty = hud_data['difficulty']
                                for fld in ['pgreat', 'great', 'good', 'bad', 'poor', 'combo_break', 'fast', 'slow']:
                                    if hud_data.get(fld) and getattr(parsed, fld) is None:
                                        setattr(parsed, fld, hud_data[fld])
                                break
                        except Exception:
                            pass
                    if parsed.ex_score:
                        break

            # 规则：普通 SP / DP 模式不存！仅记录 BATTLE 模式 (DBR / DBM)
            is_battle = parsed.battle_type in ['DBR', 'DBM'] or any('BATTLE' in opt.upper() for opt in (parsed.options or []))
            if parsed.title and parsed.ex_score and is_battle:
                raw_parsed.append({
                    'sq': sq,
                    'timestamp_sec': t_sec,
                    'timestamp_str': seconds_to_time_str(t_sec),
                    'parsed': parsed,
                    'img_path': temp_path
                })
            if progress_callback and (idx % 3 == 0 or idx == len(candidate_frames) - 1):
                progress_callback({
                    'status': 'parsing',
                    'percent': 75 + int((idx + 1) / max(1, len(candidate_frames)) * 20),
                    'message': f'解析结算成绩 ({idx + 1}/{len(candidate_frames)})...'
                })

        # Cluster and deduplicate: consecutive candidate frames for the same song (within 75 seconds)
        deduped_plays = []
        for item in raw_parsed:
            p: ParseResult = item['parsed']
            if not deduped_plays:
                deduped_plays.append(item)
                continue
            prev = deduped_plays[-1]
            time_diff = item['timestamp_sec'] - prev['timestamp_sec']
            # If same song key or title and within 75 seconds, consider it the same play
            if (p.song_key == prev['parsed'].song_key or p.title == prev['parsed'].title) and time_diff < 75.0:
                # Keep the one with higher checksum or more judges
                prev_judges = sum(1 for v in [prev['parsed'].pgreat, prev['parsed'].great, prev['parsed'].good, prev['parsed'].bad, prev['parsed'].poor] if v is not None)
                cur_judges = sum(1 for v in [p.pgreat, p.great, p.good, p.bad, p.poor] if v is not None)
                if cur_judges > prev_judges or (cur_judges == prev_judges and p.checksum_passed and not prev['parsed'].checksum_passed):
                    deduped_plays[-1] = item
            else:
                deduped_plays.append(item)

        results = []
        for item in deduped_plays:
            p: ParseResult = item['parsed']
            results.append({
                'title': p.title,
                'artist': p.artist,
                'song_key': p.song_key,
                'style': p.style,
                'difficulty': p.difficulty,
                'level': p.level,
                'battle_type': p.battle_type,
                'mirror_type': p.mirror_type,
                'mirror_desc': p.mirror_desc,
                'has_ascr': p.has_ascr,
                'displayed_lamp': p.displayed_lamp,
                'true_lamp': p.true_lamp,
                'lamp_reason': p.lamp_reason,
                'ex_score': p.ex_score,
                'max_ex': p.max_ex,
                'score_rate': p.score_rate,
                'dj_level': p.dj_level,
                'pgreat': p.pgreat,
                'great': p.great,
                'good': p.good,
                'bad': p.bad,
                'poor': p.poor,
                'fast': p.fast,
                'slow': p.slow,
                'combo_break': p.combo_break,
                'checksum_passed': p.checksum_passed,
                'timestamp_sec': item['timestamp_sec'],
                'timestamp_str': item['timestamp_str'],
                'preview_img': item['img_path']
            })

        if progress_callback:
            progress_callback({
                'status': 'completed',
                'percent': 100,
                'results': results,
                'message': f'✅ 录播扫描完成！共成功提取 {len(results)} 首结算成绩。'
            })

        return results


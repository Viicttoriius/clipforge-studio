"""Ingesta y normalización de chat a JSONL (`{t, user, text, emotes, badges}`) + listener en vivo Kick/Twitch."""

from __future__ import annotations

import asyncio
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import websockets

from .tooling import resolve_tool


def _write_normalized_jsonl(messages: list[dict[str, Any]], out_jsonl: Path) -> int:
    out_jsonl.parent.mkdir(parents=True, exist_ok=True)
    messages.sort(key=lambda m: float(m.get("t", 0.0)))
    count = 0
    with out_jsonl.open("w", encoding="utf-8") as fh:
        for msg in messages:
            t = max(0.0, round(float(msg.get("t", 0.0)), 3))
            text = str(msg.get("text", "")).strip()
            if not text:
                continue
            row = {
                "t": t,
                "user": str(msg.get("user", "anon")),
                "text": text,
                "emotes": list(msg.get("emotes", [])),
                "badges": list(msg.get("badges", [])),
            }
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            count += 1
    return count


def _convert_twitch_downloader_json(raw_json: Path, out_jsonl: Path) -> int:
    data = json.loads(raw_json.read_text(encoding="utf-8", errors="replace"))
    comments = data.get("comments", []) if isinstance(data, dict) else []
    normalized: list[dict[str, Any]] = []
    for c in comments:
        offset = c.get("content_offset_seconds", 0.0)
        commenter = c.get("commenter") or {}
        message = c.get("message") or {}
        fragments = message.get("fragments") or []
        emotes = [
            str(fr["emoticon"]["emoticon_id"])
            for fr in fragments
            if isinstance(fr, dict) and fr.get("emoticon") and fr["emoticon"].get("emoticon_id")
        ]
        badges = [
            str(b.get("_id", ""))
            for b in (message.get("user_badges") or [])
            if isinstance(b, dict) and b.get("_id")
        ]
        normalized.append(
            {
                "t": float(offset or 0.0),
                "user": commenter.get("display_name") or commenter.get("name") or "chat",
                "text": message.get("body") or "",
                "emotes": emotes,
                "badges": badges,
            }
        )
    return _write_normalized_jsonl(normalized, out_jsonl)


def _convert_ytdlp_live_chat(raw_chat_file: Path, out_jsonl: Path) -> int:
    normalized: list[dict[str, Any]] = []
    with raw_chat_file.open("r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            offset_ms = obj.get("replayChatItemAction", {}).get("videoOffsetTimeMsec")
            if offset_ms is not None:
                t = float(offset_ms) / 1000.0
                actions = obj.get("replayChatItemAction", {}).get("actions") or []
                for act in actions:
                    renderer = (
                        act.get("addChatItemAction", {})
                        .get("item", {})
                        .get("liveChatTextMessageRenderer")
                    )
                    if not renderer:
                        continue
                    runs = renderer.get("message", {}).get("runs") or []
                    txt = "".join(str(r.get("text", "")) for r in runs if isinstance(r, dict))
                    author = renderer.get("authorName", {}).get("simpleText", "chat")
                    normalized.append({"t": t, "user": author, "text": txt, "emotes": [], "badges": []})
            elif "t" in obj and "text" in obj:
                normalized.append(obj)
    return _write_normalized_jsonl(normalized, out_jsonl)


def ingest_chat_phase1(
    *,
    vod_id: str,
    platform: str,
    external_id: str,
    output_dir: str,
    source_url: str | None = None,
    existing_jsonl_path: str | None = None,
    twitch_downloader_path: str | None = None,
    yt_dlp_path: str | None = None,
) -> dict[str, Any]:
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    out_jsonl = out_dir / f"{vod_id}.chat.jsonl"

    # 1) Si ya hay un .jsonl vinculado (grabación local OBS + listener Kick/Twitch)
    if existing_jsonl_path:
        existing = Path(existing_jsonl_path).resolve()
        if existing.is_file():
            rows: list[dict[str, Any]] = []
            with existing.open("r", encoding="utf-8", errors="replace") as fh:
                for ln in fh:
                    ln = ln.strip()
                    if not ln:
                        continue
                    try:
                        rows.append(json.loads(ln))
                    except json.JSONDecodeError:
                        continue
            count = _write_normalized_jsonl(rows, out_jsonl)
            return {"available": count > 0, "source": "local_jsonl", "chatPath": str(out_jsonl), "messageCount": count}

    # 2) TwitchDownloaderCLI para VODs de Twitch
    if platform == "twitch" and external_id.isdigit():
        td_bin = resolve_tool(twitch_downloader_path, ["TwitchDownloaderCLI"])
        if td_bin:
            raw_json = out_dir / f"{vod_id}.twitch_raw.json"
            cmd = [td_bin, "chatdownload", "--id", external_id, "-o", str(raw_json)]
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=900, check=False)
            if res.returncode == 0 and raw_json.is_file():
                try:
                    count = _convert_twitch_downloader_json(raw_json, out_jsonl)
                    return {
                        "available": count > 0,
                        "source": "twitch_downloader_cli",
                        "chatPath": str(out_jsonl),
                        "messageCount": count,
                    }
                finally:
                    raw_json.unlink(missing_ok=True)

    # 3) Fallback yt-dlp live_chat si la plataforma expone replay de chat
    if source_url:
        yt_bin = resolve_tool(yt_dlp_path, ["yt-dlp"])
        yt_prefix = [yt_bin] if yt_bin and yt_dlp_path else [sys.executable, "-m", "yt_dlp"]
        if yt_prefix:
            tpl = str(out_dir / f"{vod_id}.ychat")
            for f in out_dir.glob(f"{vod_id}.ychat*"):
                f.unlink(missing_ok=True)
            cmd = [
                *yt_prefix,
                "--skip-download",
                "--no-warnings",
                "--write-subs",
                "--sub-langs",
                "live_chat",
                "-o",
                tpl,
                source_url,
            ]
            subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False)
            candidates = list(out_dir.glob(f"{vod_id}.ychat*"))
            if candidates:
                raw_file = candidates[0]
                try:
                    count = _convert_ytdlp_live_chat(raw_file, out_jsonl)
                    if count > 0:
                        return {
                            "available": True,
                            "source": "yt_dlp_live_chat",
                            "chatPath": str(out_jsonl),
                            "messageCount": count,
                        }
                finally:
                    for f in candidates:
                        f.unlink(missing_ok=True)

    return {"available": False, "source": "none", "chatPath": None, "messageCount": 0}


class LiveChatRecorderManager:
    """Grabador asíncrono en vivo de chat Twitch (IRC WS anónimo) y Kick (Pusher WS) hacia `.jsonl` local."""

    def __init__(self) -> None:
        self._tasks: dict[str, tuple[asyncio.Task[None], dict[str, Any]]] = {}

    def list_active(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for session_id, (task, info) in list(self._tasks.items()):
            if task.done():
                self._tasks.pop(session_id, None)
                continue
            out.append(
                {
                    **info,
                    "elapsedSec": round(time.time() - float(info["startedEpoch"]), 1),
                }
            )
        return out

    async def start(self, *, platform: str, channel: str, output_jsonl_path: str) -> dict[str, Any]:
        slug = channel.strip().lstrip("@").lower()
        session_id = f"{platform}:{slug}"
        if session_id in self._tasks and not self._tasks[session_id][0].done():
            return self._tasks[session_id][1]

        out_path = Path(output_jsonl_path).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        info: dict[str, Any] = {
            "sessionId": session_id,
            "platform": platform,
            "channel": slug,
            "outputPath": str(out_path),
            "startedEpoch": time.time(),
            "messagesCaptured": 0,
        }

        if platform == "twitch":
            task = asyncio.create_task(self._record_twitch(slug, out_path, info))
        elif platform == "kick":
            task = asyncio.create_task(self._record_kick(slug, out_path, info))
        else:
            raise ValueError(f"Plataforma no soportada para listener en vivo: {platform}")

        self._tasks[session_id] = (task, info)
        return info

    async def stop(self, session_id: str) -> dict[str, Any] | None:
        entry = self._tasks.pop(session_id, None)
        if not entry:
            return None
        task, info = entry
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        return info

    async def _record_twitch(self, channel: str, out_path: Path, info: dict[str, Any]) -> None:
        t0 = float(info["startedEpoch"])
        privmsg_re = re.compile(r"^(?:@([^ ]+) )?:([^!]+)!.* PRIVMSG #\S+ :(.*)$")
        with out_path.open("a", encoding="utf-8") as fh:
            async with websockets.connect("wss://irc-ws.chat.twitch.tv:443") as ws:
                await ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands")
                await ws.send("PASS SCHMOOPIIE")
                await ws.send("NICK justinfan73921")
                await ws.send(f"JOIN #{channel}")
                async for raw in ws:
                    for line in str(raw).splitlines():
                        if line.startswith("PING"):
                            await ws.send(line.replace("PING", "PONG", 1))
                            continue
                        m = privmsg_re.match(line)
                        if not m:
                            continue
                        tags_raw, user, text = m.group(1) or "", m.group(2), m.group(3).strip()
                        emotes: list[str] = []
                        badges: list[str] = []
                        for kv in tags_raw.split(";"):
                            if kv.startswith("emotes=") and len(kv) > 7:
                                emotes = [e.split(":")[0] for e in kv[7:].split("/") if e]
                            elif kv.startswith("badges=") and len(kv) > 7:
                                badges = [b.split("/")[0] for b in kv[7:].split(",") if b]
                        row = {
                            "t": round(max(0.0, time.time() - t0), 3),
                            "user": user,
                            "text": text,
                            "emotes": emotes,
                            "badges": badges,
                        }
                        fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                        fh.flush()
                        info["messagesCaptured"] = int(info["messagesCaptured"]) + 1

    async def _record_kick(self, channel: str, out_path: Path, info: dict[str, Any]) -> None:
        req = urllib.request.Request(
            f"https://kick.com/api/v2/channels/{channel}",
            headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            meta = json.loads(resp.read().decode("utf-8"))
        chatroom_id = meta.get("chatroom", {}).get("id")
        if not chatroom_id:
            raise RuntimeError(f"No se pudo resolver chatroom.id para el canal de Kick '{channel}'")

        pusher_url = (
            "wss://ws-us2.pusher.com/app/32cbd69e4b950bf97679"
            "?protocol=7&client=js&version=8.4.0-rc2&flash=false"
        )
        t0 = float(info["startedEpoch"])
        emote_re = re.compile(r"\[emote:(\d+):([^\]]+)\]")
        with out_path.open("a", encoding="utf-8") as fh:
            async with websockets.connect(pusher_url) as ws:
                sub = {
                    "event": "pusher:subscribe",
                    "data": {"auth": "", "channel": f"chatrooms.{chatroom_id}.v2"},
                }
                await ws.send(json.dumps(sub))
                async for raw in ws:
                    pkt = json.loads(str(raw))
                    if pkt.get("event") == "pusher:ping":
                        await ws.send(json.dumps({"event": "pusher:pong", "data": {}}))
                        continue
                    if "ChatMessageEvent" not in str(pkt.get("event", "")):
                        continue
                    payload = json.loads(pkt.get("data", "{}"))
                    content = str(payload.get("content", "")).strip()
                    if not content:
                        continue
                    emotes = [m.group(2) for m in emote_re.finditer(content)]
                    clean_text = emote_re.sub(r"\2", content)
                    sender = payload.get("sender") or {}
                    row = {
                        "t": round(max(0.0, time.time() - t0), 3),
                        "user": sender.get("username", "kick_user"),
                        "text": clean_text,
                        "emotes": emotes,
                        "badges": [
                            str(b.get("type", ""))
                            for b in (sender.get("identity", {}).get("badges") or [])
                            if isinstance(b, dict)
                        ],
                    }
                    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                    fh.flush()
                    info["messagesCaptured"] = int(info["messagesCaptured"]) + 1


live_chat_manager = LiveChatRecorderManager()

#!/usr/bin/env python3
"""Local loopback HEVC -> H.264 VA-API fMP4 WebSocket bridge (127.0.0.1:19845).

Receives fragmented MP4 (HEVC/H.265 + optional AAC) binary chunks over a
loopback WebSocket from an authenticated browser extension/page, transcodes
video via Intel VA-API (`h264_vaapi`, auto-falling back to `libx264` ultrafast
before emitting `moov`), and streams back RFC 6455 MSE-ready frames:
  1. Text JSON: {"type": "mse", "value": "video/mp4; codecs=\"avc1.XXXXXX[,mp4a.40.2]\""}
  2. Binary:    ftyp + moov initialization segment
  3. Binary:    [styp +] moof + mdat media segments

Security invariants:
- Binds strictly to 127.0.0.1 (never 0.0.0.0).
- Makes ZERO outbound network requests (pure stdin -> ffmpeg -> stdout pipe).
- Allows only absent/"null", chrome-extension://, localhost, 127.0.0.1,
  private RFC1918 LAN IPs, or *.local Origin headers.
- Enforces max concurrent workers, max frame size, idle timeout, and strict
  child ffmpeg teardown on disconnect.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import ipaddress
import json
import os
import shutil
import signal
import struct
import sys
from typing import Optional
from urllib.parse import urlparse

BIND_HOST = "127.0.0.1"
DEFAULT_PORT = 19845
DEFAULT_MAX_WORKERS = 6
MAX_WS_FRAME_BYTES = 4 * 1024 * 1024
MAX_INITIAL_BUFFER_BYTES = 512 * 1024
IDLE_TIMEOUT_SECS = 30.0
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
DEFAULT_VAAPI_DEVICE = "/dev/dri/renderD128"
DEFAULT_LIBVA_DRIVERS_PATH = "/run/opengl-driver/lib/dri:/run/opengl-driver-32/lib/dri"


def _parse_int_env(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        val = int(raw)
    except ValueError:
        return default
    return max(minimum, min(maximum, val))


def is_private_lan_host(hostname: str) -> bool:
    host = (hostname or "").strip().lower().strip("[]")
    if not host:
        return False
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
        return True
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return bool(addr.is_private or addr.is_loopback)


def is_allowed_origin(origin: Optional[str]) -> bool:
    if origin is None:
        return True
    cleaned = origin.strip()
    if not cleaned or cleaned.lower() == "null":
        return True
    if cleaned.lower().startswith("chrome-extension://"):
        return True
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https"):
        return False
    return is_private_lan_host(parsed.hostname or "")


def parse_avcc_codec(moov_bytes: bytes, normalize_high_profile: bool = False) -> Optional[str]:
    """Extract RFC 6381 avc1 codec string from the first avcC box inside moov."""
    idx = 0
    end = len(moov_bytes)
    while True:
        pos = moov_bytes.find(b"avcC", idx)
        if pos < 4 or pos + 8 > end:
            return None
        box_start = pos - 4
        box_size = struct.unpack_from(">I", moov_bytes, box_start)[0]
        if 12 <= box_size <= (end - box_start):
            payload = pos + 4
            if payload + 4 <= end and moov_bytes[payload] == 1:
                profile = moov_bytes[payload + 1]
                compat = moov_bytes[payload + 2]
                level = moov_bytes[payload + 3]
                if normalize_high_profile and profile == 0x64 and compat != 0x00:
                    compat = 0x00
                return f"avc1.{profile:02X}{compat:02X}{level:02X}"
        idx = pos + 4


def has_mp4a_atom(moov_bytes: bytes) -> bool:
    """Detect whether an AAC/mp4a audio track exists inside moov."""
    idx = 0
    end = len(moov_bytes)
    while True:
        pos = moov_bytes.find(b"mp4a", idx)
        if pos < 4 or pos + 8 > end:
            return False
        box_start = pos - 4
        box_size = struct.unpack_from(">I", moov_bytes, box_start)[0]
        if 28 <= box_size <= (end - box_start):
            return True
        idx = pos + 4


def build_mse_mime(moov_bytes: bytes, normalize_high_profile: bool = False) -> str:
    video_codec = parse_avcc_codec(moov_bytes, normalize_high_profile=normalize_high_profile) or "avc1.640028"
    codecs = [video_codec]
    if has_mp4a_atom(moov_bytes):
        codecs.append("mp4a.40.2")
    return f'video/mp4; codecs="{",".join(codecs)}"'


def resolve_ffmpeg_bin() -> str:
    explicit = os.environ.get("OMNI_HEVC_BRIDGE_FFMPEG", "").strip()
    if explicit and os.path.isfile(explicit) and os.access(explicit, os.X_OK):
        return explicit
    return shutil.which("ffmpeg") or "ffmpeg"


def vaapi_available() -> bool:
    if os.environ.get("OMNI_HEVC_BRIDGE_SW_ONLY", "0") == "1":
        return False
    device = os.environ.get("OMNI_HEVC_BRIDGE_VAAPI_DEVICE", DEFAULT_VAAPI_DEVICE)
    return os.path.exists(device) and os.access(device, os.R_OK)


def build_ffmpeg_args(ffmpeg_bin: str, use_vaapi: bool) -> list[str]:
    base = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "warning",
        "-fflags",
        "+nobuffer+discardcorrupt+genpts",
        "-flags",
        "low_delay",
        "-analyzeduration",
        "1000000",
        "-probesize",
        "1000000",
        "-f",
        "mp4",
        "-i",
        "pipe:0",
    ]
    if use_vaapi:
        device = os.environ.get("OMNI_HEVC_BRIDGE_VAAPI_DEVICE", DEFAULT_VAAPI_DEVICE)
        video_args = [
            "-vaapi_device",
            device,
            "-vf",
            "format=nv12,hwupload",
            "-c:v",
            "h264_vaapi",
            "-profile:v",
            "high",
            "-qp",
            "24",
            "-g",
            "20",
            "-bf",
            "0",
        ]
    else:
        video_args = [
            "-threads",
            "2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-profile:v",
            "high",
            "-crf",
            "24",
            "-g",
            "20",
            "-bf",
            "0",
            "-pix_fmt",
            "yuv420p",
        ]
    tail = [
        "-c:a",
        "copy",
        "-f",
        "mp4",
        "-movflags",
        "+frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset",
        "-frag_duration",
        "100000",
        "-flush_packets",
        "1",
        "pipe:1",
    ]
    return base + video_args + tail


def build_ffmpeg_env(use_vaapi: bool) -> dict[str, str]:
    env = dict(os.environ)
    if use_vaapi:
        env.setdefault("LIBVA_DRIVERS_PATH", DEFAULT_LIBVA_DRIVERS_PATH)
        env.setdefault("LIBVA_DRIVER_NAME", "i965")
    return env


def _ws_encode_frame(opcode: int, payload: bytes) -> bytes:
    length = len(payload)
    header = bytearray([0x80 | (opcode & 0x0F)])
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack(">H", length))
    else:
        header.append(127)
        header.extend(struct.pack(">Q", length))
    return bytes(header) + payload


async def ws_send(
    writer: asyncio.StreamWriter,
    lock: asyncio.Lock,
    opcode: int,
    payload: bytes,
) -> None:
    frame = _ws_encode_frame(opcode, payload)
    async with lock:
        if writer.is_closing():
            raise ConnectionResetError("websocket closing")
        writer.write(frame)
        await writer.drain()


async def ws_send_text(writer: asyncio.StreamWriter, lock: asyncio.Lock, text: str) -> None:
    await ws_send(writer, lock, 0x1, text.encode("utf-8"))


async def ws_send_binary(writer: asyncio.StreamWriter, lock: asyncio.Lock, data: bytes) -> None:
    await ws_send(writer, lock, 0x2, data)


async def ws_read_message(
    reader: asyncio.StreamReader,
    timeout: float = IDLE_TIMEOUT_SECS,
) -> tuple[int, bytes]:
    """Read one complete RFC 6455 message (handling fragmented continuation frames)."""
    fragments: list[bytes] = []
    msg_opcode: Optional[int] = None
    total_len = 0

    while True:
        hdr = await asyncio.wait_for(reader.readexactly(2), timeout=timeout)
        b1, b2 = hdr[0], hdr[1]
        fin = bool(b1 & 0x80)
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F

        if length == 126:
            ext = await asyncio.wait_for(reader.readexactly(2), timeout=timeout)
            length = struct.unpack(">H", ext)[0]
        elif length == 127:
            ext = await asyncio.wait_for(reader.readexactly(8), timeout=timeout)
            length = struct.unpack(">Q", ext)[0]

        if length > MAX_WS_FRAME_BYTES:
            raise ValueError(f"WS frame too large: {length} bytes")

        mask_key = b""
        if masked:
            mask_key = await asyncio.wait_for(reader.readexactly(4), timeout=timeout)

        payload = b""
        if length > 0:
            raw = await asyncio.wait_for(reader.readexactly(length), timeout=timeout)
            if masked:
                payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(raw))
            else:
                payload = raw

        # Control frames may appear between fragmented data frames.
        if opcode >= 0x8:
            return opcode, payload

        if opcode == 0x0:
            if msg_opcode is None:
                raise ValueError("unexpected continuation frame")
        else:
            if msg_opcode is not None:
                raise ValueError("interleaved non-continuation frame")
            msg_opcode = opcode

        total_len += len(payload)
        if total_len > MAX_WS_FRAME_BYTES:
            raise ValueError(f"WS message too large: {total_len} bytes")
        fragments.append(payload)

        if fin:
            return msg_opcode or 0x2, b"".join(fragments)


async def read_mp4_box(stream: asyncio.StreamReader) -> Optional[tuple[bytes, bytes]]:
    """Read a single MP4 box (fourcc, full_box_bytes) from an async stream."""
    try:
        hdr = await stream.readexactly(8)
    except asyncio.IncompleteReadError:
        return None
    size, box_type = struct.unpack(">I4s", hdr)
    if size == 1:
        try:
            ext = await stream.readexactly(8)
        except asyncio.IncompleteReadError:
            return None
        size = struct.unpack(">Q", ext)[0]
        if size < 16 or size > 64 * 1024 * 1024:
            return None
        rem = size - 16
        hdr_full = hdr + ext
    elif size == 0:
        return None
    else:
        if size < 8 or size > 64 * 1024 * 1024:
            return None
        rem = size - 8
        hdr_full = hdr

    try:
        body = await stream.readexactly(rem) if rem > 0 else b""
    except asyncio.IncompleteReadError:
        return None
    return box_type, hdr_full + body


async def terminate_process(proc: Optional[asyncio.subprocess.Process]) -> None:
    if proc is None:
        return
    try:
        if proc.stdin and not proc.stdin.is_closing():
            proc.stdin.close()
    except Exception:
        pass
    if proc.returncode is not None:
        return
    try:
        proc.terminate()
    except ProcessLookupError:
        return
    try:
        await asyncio.wait_for(proc.wait(), timeout=0.5)
        return
    except asyncio.TimeoutError:
        pass
    try:
        proc.kill()
    except ProcessLookupError:
        return
    try:
        await asyncio.wait_for(proc.wait(), timeout=1.0)
    except asyncio.TimeoutError:
        pass


class BridgeServer:
    def __init__(self, port: int, max_workers: int, ffmpeg_bin: str) -> None:
        self.port = port
        self.max_workers = max_workers
        self.ffmpeg_bin = ffmpeg_bin
        self.active_workers = 0
        self.normalize_high_profile = (
            os.environ.get("OMNI_HEVC_BRIDGE_NORMALIZE_AVC1", "1") != "0"
        )
        self._server: Optional[asyncio.base_events.Server] = None

    def _log(self, msg: str) -> None:
        print(f"[omni-hevc-bridge] {msg}", file=sys.stderr, flush=True)

    async def _send_http(
        self,
        writer: asyncio.StreamWriter,
        status: str,
        body: bytes = b"",
        content_type: str = "text/plain; charset=utf-8",
    ) -> None:
        headers = (
            f"HTTP/1.1 {status}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Content-Length: {len(body)}\r\n"
            "Cache-Control: no-store\r\n"
            "Connection: close\r\n\r\n"
        ).encode("ascii")
        writer.write(headers + body)
        await writer.drain()

    async def handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_hdr = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10.0)
        except Exception:
            writer.close()
            await writer.wait_closed()
            return

        lines = raw_hdr.decode("latin-1", errors="replace").split("\r\n")
        if not lines:
            writer.close()
            await writer.wait_closed()
            return

        parts = lines[0].split(" ")
        if len(parts) < 2:
            await self._send_http(writer, "400 Bad Request", b"bad request\n")
            writer.close()
            await writer.wait_closed()
            return

        method, raw_path = parts[0].upper(), parts[1]
        path = raw_path.split("?", 1)[0]
        headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        if method == "GET" and path == "/health":
            payload = json.dumps(
                {
                    "ok": True,
                    "activeWorkers": self.active_workers,
                    "maxWorkers": self.max_workers,
                    "vaapi": vaapi_available(),
                }
            ).encode("utf-8")
            await self._send_http(writer, "200 OK", payload, "application/json")
            writer.close()
            await writer.wait_closed()
            return

        if method != "GET" or path != "/transcode":
            await self._send_http(writer, "404 Not Found", b"not found\n")
            writer.close()
            await writer.wait_closed()
            return

        origin = headers.get("origin")
        if not is_allowed_origin(origin):
            self._log(f"rejected origin: {origin!r}")
            await self._send_http(writer, "403 Forbidden", b"origin not allowed\n")
            writer.close()
            await writer.wait_closed()
            return

        ws_key = headers.get("sec-websocket-key", "")
        if headers.get("upgrade", "").lower() != "websocket" or not ws_key:
            await self._send_http(writer, "400 Bad Request", b"expected websocket upgrade\n")
            writer.close()
            await writer.wait_closed()
            return

        if self.active_workers >= self.max_workers:
            await self._send_http(writer, "503 Service Unavailable", b"max workers reached\n")
            writer.close()
            await writer.wait_closed()
            return

        accept = base64.b64encode(
            hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        handshake = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode("ascii")
        writer.write(handshake)
        await writer.drain()

        self.active_workers += 1
        try:
            await self._run_transcode_session(reader, writer)
        finally:
            self.active_workers = max(0, self.active_workers - 1)
            try:
                if not writer.is_closing():
                    writer.close()
                await writer.wait_closed()
            except Exception:
                pass

    async def _run_transcode_session(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        ws_lock = asyncio.Lock()
        initial_chunks: list[bytes] = []
        initial_bytes = 0
        moov_emitted = False
        closed = False
        use_vaapi = vaapi_available()
        fallback_attempted = not use_vaapi
        proc: Optional[asyncio.subprocess.Process] = None
        proc_lock = asyncio.Lock()
        stderr_tail: list[str] = []
        restart_event = asyncio.Event()

        async def drain_stderr(p: asyncio.subprocess.Process) -> None:
            if not p.stderr:
                return
            try:
                while True:
                    line = await p.stderr.readline()
                    if not line:
                        break
                    text = line.decode("utf-8", errors="replace").strip()
                    if text:
                        stderr_tail.append(text)
                        if len(stderr_tail) > 12:
                            stderr_tail.pop(0)
            except Exception:
                pass

        async def spawn_worker(vaapi_mode: bool) -> asyncio.subprocess.Process:
            args = build_ffmpeg_args(self.ffmpeg_bin, use_vaapi=vaapi_mode)
            mode_label = "h264_vaapi" if vaapi_mode else "libx264"
            self._log(f"starting worker ({mode_label}) active={self.active_workers}")
            p = await asyncio.create_subprocess_exec(
                *args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=build_ffmpeg_env(vaapi_mode),
            )
            asyncio.create_task(drain_stderr(p))
            return p

        async def read_ffmpeg_loop() -> None:
            nonlocal proc, moov_emitted, fallback_attempted, use_vaapi
            while not closed:
                async with proc_lock:
                    cur = proc
                if cur is None or cur.stdout is None:
                    return

                init_boxes: list[bytes] = []
                got_moov = False
                pending_media: list[bytes] = []
                pending_types: list[bytes] = []

                while not closed:
                    box = await read_mp4_box(cur.stdout)
                    if box is None:
                        break
                    box_type, box_bytes = box
                    if not got_moov:
                        init_boxes.append(box_bytes)
                        if box_type == b"moov":
                            got_moov = True
                            moov_emitted = True
                            mime = build_mse_mime(
                                box_bytes,
                                normalize_high_profile=self.normalize_high_profile,
                            )
                            init_segment = b"".join(init_boxes)
                            init_boxes.clear()
                            await ws_send_text(
                                writer,
                                ws_lock,
                                json.dumps({"type": "mse", "value": mime}),
                            )
                            await ws_send_binary(writer, ws_lock, init_segment)
                            self._log(
                                f"init sent mode={'h264_vaapi' if use_vaapi else 'libx264'} "
                                f"mime={mime} initBytes={len(init_segment)}"
                            )
                    else:
                        pending_media.append(box_bytes)
                        pending_types.append(box_type)
                        # Pair [styp] + moof + mdat into one complete MSE appendBuffer frame.
                        if box_type == b"mdat":
                            segment = b"".join(pending_media)
                            pending_media.clear()
                            pending_types.clear()
                            await ws_send_binary(writer, ws_lock, segment)
                        elif len(pending_media) >= 4:
                            segment = b"".join(pending_media)
                            pending_media.clear()
                            pending_types.clear()
                            await ws_send_binary(writer, ws_lock, segment)

                if closed:
                    return

                rc = await cur.wait()
                if not moov_emitted and not fallback_attempted and use_vaapi:
                    fallback_attempted = True
                    use_vaapi = False
                    self._log(
                        f"h264_vaapi exited early (rc={rc}) before moov; falling back to libx264 "
                        f"stderr={' | '.join(stderr_tail[-3:])}"
                    )
                    stderr_tail.clear()
                    new_proc = await spawn_worker(False)
                    async with proc_lock:
                        proc = new_proc
                        replay = list(initial_chunks)
                    if new_proc.stdin and replay:
                        for ch in replay:
                            new_proc.stdin.write(ch)
                        await new_proc.stdin.drain()
                    restart_event.set()
                    continue

                err_summary = " | ".join(stderr_tail[-2:]) or f"ffmpeg exited rc={rc}"
                self._log(f"worker stopped rc={rc} moov={moov_emitted} note={err_summary}")
                if not moov_emitted:
                    try:
                        await ws_send_text(
                            writer,
                            ws_lock,
                            json.dumps({"type": "error", "value": f"mse: {err_summary}"}),
                        )
                    except Exception:
                        pass
                return

        async def read_ws_loop() -> None:
            nonlocal closed, initial_bytes
            while not closed:
                opcode, payload = await ws_read_message(reader, timeout=IDLE_TIMEOUT_SECS)
                if opcode == 0x8:  # close
                    closed = True
                    try:
                        await ws_send(writer, ws_lock, 0x8, b"")
                    except Exception:
                        pass
                    return
                if opcode == 0x9:  # ping
                    await ws_send(writer, ws_lock, 0xA, payload)
                    continue
                if opcode == 0xA:  # pong
                    continue
                if opcode == 0x2 and payload:
                    if not moov_emitted and initial_bytes < MAX_INITIAL_BUFFER_BYTES:
                        room = MAX_INITIAL_BUFFER_BYTES - initial_bytes
                        chunk = payload[:room]
                        initial_chunks.append(chunk)
                        initial_bytes += len(chunk)
                    elif moov_emitted and initial_chunks:
                        initial_chunks.clear()

                    async with proc_lock:
                        cur = proc
                    if cur and cur.stdin and not cur.stdin.is_closing():
                        try:
                            cur.stdin.write(payload)
                            await cur.stdin.drain()
                        except (BrokenPipeError, ConnectionResetError):
                            if not restart_event.is_set() and (moov_emitted or fallback_attempted):
                                return
                            restart_event.clear()

        try:
            proc = await spawn_worker(use_vaapi)
            ws_task = asyncio.create_task(read_ws_loop())
            ff_task = asyncio.create_task(read_ffmpeg_loop())
            done, pending = await asyncio.wait(
                {ws_task, ff_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            closed = True
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc and not isinstance(
                    exc,
                    (
                        asyncio.CancelledError,
                        asyncio.IncompleteReadError,
                        asyncio.TimeoutError,
                        ConnectionResetError,
                        BrokenPipeError,
                    ),
                ):
                    self._log(f"session error: {type(exc).__name__}: {exc}")
            for task in pending:
                try:
                    await task
                except BaseException:
                    pass
        except Exception as exc:
            self._log(f"transcode setup failed: {type(exc).__name__}: {exc}")
            try:
                await ws_send_text(
                    writer,
                    ws_lock,
                    json.dumps({"type": "error", "value": f"mse: bridge error: {exc}"}),
                )
            except Exception:
                pass
        finally:
            closed = True
            await terminate_process(proc)
            self._log(f"worker cleaned up active={max(0, self.active_workers - 1)}")

    async def serve(self) -> None:
        self._server = await asyncio.start_server(
            self.handle_client,
            host=BIND_HOST,
            port=self.port,
            reuse_address=True,
        )
        self._log(
            f"listening on http://{BIND_HOST}:{self.port} "
            f"(ffmpeg={self.ffmpeg_bin}, vaapi={vaapi_available()}, maxWorkers={self.max_workers})"
        )
        stop_event = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass
        async with self._server:
            await stop_event.wait()
        self._log("shutting down cleanly")


def main() -> int:
    port = _parse_int_env("OMNI_HEVC_BRIDGE_PORT", DEFAULT_PORT, 1024, 65535)
    max_workers = _parse_int_env("OMNI_HEVC_BRIDGE_MAX_WORKERS", DEFAULT_MAX_WORKERS, 1, 16)
    ffmpeg_bin = resolve_ffmpeg_bin()
    srv = BridgeServer(port=port, max_workers=max_workers, ffmpeg_bin=ffmpeg_bin)
    try:
        asyncio.run(srv.serve())
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())

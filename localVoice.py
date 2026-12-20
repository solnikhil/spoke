import argparse
import datetime
import importlib.util
import json
import os
import sys
import threading
import time
from collections import deque
from pathlib import Path

if "--status" not in sys.argv:
    import numpy as np

SAMPLE_RATE = 16000
FRAME_SAMPLES = 1280
FRAME_BYTES = FRAME_SAMPLES * 2
FRAME_MS = 80
MAX_QUEUED_FRAMES = 375
ENGINES = ("moonshine", "whisper", "parakeet")
MOONSHINE_ARCH = os.environ.get("SPOKE_VOICE_MOONSHINE_ARCH", "small-streaming").strip() or "small-streaming"
WHISPER_MODEL = os.environ.get("SPOKE_VOICE_WHISPER_MODEL", "base").strip() or "base"
WHISPER_REPO_PREFIX = "Systran/faster-whisper-"
WHISPER_LANGUAGE_RAW = os.environ.get("SPOKE_VOICE_WHISPER_LANGUAGE", "en").strip().lower()
WHISPER_LANGUAGE = None if WHISPER_LANGUAGE_RAW in ("", "auto", "none") else WHISPER_LANGUAGE_RAW
WHISPER_REQUIRED = ("config.json", "model.bin", "tokenizer.json")
WHISPER_OPTIONAL = ("vocabulary.txt", "preprocessor_config.json")
PARAKEET_MODEL = "nemo-parakeet-tdt-0.6b-v3"
PARAKEET_QUANTIZATION = "int8"
PARAKEET_REQUIRED = ("config.json", "encoder-model.int8.onnx", "decoder_joint-model.int8.onnx", "vocab.txt")
PARAKEET_DIR = "parakeet-v3"
ENGINE_MODULES = {"moonshine": "moonshine_voice", "whisper": "faster_whisper", "parakeet": "onnx_asr"}
REFINE_MAX_FRAMES = 300
REFINE_MIN_SAMPLES = 1600
REFINE_FLOOR = 0.006
REFINE_PEAK_RATIO = 0.18
REFINE_PAD_FRAMES = 2


def log(message):
    try:
        sys.stderr.write(f"[localVoice] {message}\n")
        sys.stderr.flush()
    except Exception:
        pass


def voice_root():
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
    return Path(base) / "Spoke" / "voice"


def marker_path(engine):
    return voice_root() / engine / "ready.json"


def read_marker(engine):
    try:
        data = json.loads(marker_path(engine).read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict) or data.get("engine") != engine:
        return None
    return data


def write_marker(engine, payload):
    path = marker_path(engine)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def files_present(directory, names):
    if not isinstance(directory, Path) or not directory.is_dir():
        return False
    for name in names:
        candidate = directory / name
        try:
            if not candidate.is_file() or candidate.stat().st_size <= 0:
                return False
        except OSError:
            return False
    return True


def resolve_model_dir(marker):
    root = voice_root()
    for key in ("model_path", "model_dir"):
        value = marker.get(key)
        if isinstance(value, str) and value and Path(value).is_dir():
            return Path(value)
    rel = marker.get("model_relpath")
    if isinstance(rel, str) and rel:
        candidate = (root / rel).resolve()
        if candidate.is_dir():
            return candidate
    return None


def marker_problem(engine, marker):
    if marker is None:
        return "not provisioned"
    if engine == "moonshine":
        if marker.get("arch") != MOONSHINE_ARCH:
            return f"provisioned arch {marker.get('arch')!r} does not match {MOONSHINE_ARCH!r}"
        directory = resolve_model_dir(marker)
        names = marker.get("files")
        if not isinstance(names, list) or not names:
            return "provision marker has no files"
        if not files_present(directory, [str(name) for name in names]):
            return "model files are missing"
        return None
    if engine == "whisper":
        if marker.get("model") != WHISPER_MODEL:
            return f"provisioned model {marker.get('model')!r} does not match {WHISPER_MODEL!r}"
        directory = resolve_model_dir(marker)
        if not files_present(directory, WHISPER_REQUIRED):
            return "model files are missing"
        return None
    if engine == "parakeet":
        if marker.get("model") != PARAKEET_MODEL or marker.get("quantization") != PARAKEET_QUANTIZATION:
            return "provision marker does not match the parakeet engine"
        directory = resolve_model_dir(marker)
        if not files_present(directory, PARAKEET_REQUIRED):
            return "model files are missing"
        return None
    return "unknown engine"


def module_available(engine):
    name = ENGINE_MODULES.get(engine)
    if not name:
        return False
    try:
        return all(importlib.util.find_spec(package) is not None for package in (name, "numpy"))
    except Exception:
        return False


def engine_status(engine):
    try:
        problem = marker_problem(engine, read_marker(engine))
    except Exception:
        problem = "status check failed"
    return problem is None and module_available(engine)


def status():
    return {engine: bool(engine_status(engine)) for engine in ENGINES}


def provision_moonshine():
    from moonshine_voice import get_model_for_language, string_to_model_arch
    from moonshine_voice.download import find_model_info, get_components_for_model_info

    arch = string_to_model_arch(MOONSHINE_ARCH)
    root = voice_root() / "moonshine"
    root.mkdir(parents=True, exist_ok=True)
    model_root, model_arch = get_model_for_language("en", arch, cache_root=root)
    model_dir = Path(model_root)
    files = [str(name) for name in get_components_for_model_info(find_model_info("en", arch))]
    if not files or not files_present(model_dir, files):
        raise RuntimeError("moonshine model files failed verification")
    payload = {
        "engine": "moonshine",
        "arch": MOONSHINE_ARCH,
        "language": "en",
        "model_path": str(model_dir),
        "model_relpath": os.path.relpath(str(model_dir), str(voice_root())),
        "files": files,
        "provisioned_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    write_marker("moonshine", payload)
    return payload


def provision_whisper():
    from huggingface_hub import snapshot_download

    repo = WHISPER_REPO_PREFIX + WHISPER_MODEL
    dest = voice_root() / ("whisper-" + WHISPER_MODEL)
    dest.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=repo, local_dir=str(dest), allow_patterns=list(WHISPER_REQUIRED + WHISPER_OPTIONAL))
    if not files_present(dest, WHISPER_REQUIRED):
        raise RuntimeError("whisper model files failed verification")
    payload = {
        "engine": "whisper",
        "model": WHISPER_MODEL,
        "repo": repo,
        "model_path": str(dest),
        "model_relpath": os.path.relpath(str(dest), str(voice_root())),
        "files": list(WHISPER_REQUIRED),
        "provisioned_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    write_marker("whisper", payload)
    return payload


def provision_parakeet():
    import onnx_asr

    dest = voice_root() / PARAKEET_DIR
    dest.mkdir(parents=True, exist_ok=True)
    model = onnx_asr.load_model(PARAKEET_MODEL, path=str(dest), quantization=PARAKEET_QUANTIZATION)
    smoke = model.recognize(np.zeros(SAMPLE_RATE // 10, dtype=np.float32), sample_rate=SAMPLE_RATE)
    if not isinstance(smoke, str):
        raise RuntimeError("parakeet smoke check failed")
    del model
    if not files_present(dest, PARAKEET_REQUIRED):
        raise RuntimeError("parakeet model files failed verification")
    payload = {
        "engine": "parakeet",
        "model": PARAKEET_MODEL,
        "quantization": PARAKEET_QUANTIZATION,
        "repo": "istupakov/parakeet-tdt-0.6b-v3-onnx",
        "model_path": str(dest),
        "model_relpath": os.path.relpath(str(dest), str(voice_root())),
        "files": list(PARAKEET_REQUIRED),
        "provisioned_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    write_marker("parakeet", payload)
    return payload


def provision(engine):
    if engine == "moonshine":
        return provision_moonshine()
    if engine == "whisper":
        return provision_whisper()
    if engine == "parakeet":
        return provision_parakeet()
    raise ValueError(f"unknown engine: {engine}")


def clean_text(value):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


class Protocol:
    def __init__(self, fd):
        self.fd = fd
        self.lock = threading.Lock()

    def send(self, obj):
        data = (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        with self.lock:
            view = memoryview(data)
            while len(view):
                try:
                    written = os.write(self.fd, view)
                except OSError:
                    return
                if written <= 0:
                    return
                view = view[written:]


class TurnWriter:
    def __init__(self, proto):
        self.proto = proto
        self.turn = 0
        self.partial = ""

    def update(self, text):
        text = clean_text(text)
        if not text or text == self.partial:
            return
        self.partial = text
        self.proto.send({"type": "TurnInfo", "event": "Update", "turn_index": self.turn, "transcript": text})

    def finish(self, text):
        text = clean_text(text)
        if text or self.partial:
            self.proto.send({"type": "TurnInfo", "event": "EndOfTurn", "turn_index": self.turn, "transcript": text})
            self.turn += 1
        self.partial = ""


def frame_rms(frame):
    return float(np.sqrt(float(np.mean(frame * frame))))


class MoonshineEngine:
    def __init__(self, proto, marker, refiner=None):
        from moonshine_voice import Transcriber, string_to_model_arch

        model_dir = resolve_model_dir(marker)
        if model_dir is None:
            raise RuntimeError("moonshine model directory missing")
        arch = string_to_model_arch(str(marker.get("arch") or MOONSHINE_ARCH))
        self.writer = TurnWriter(proto)
        self.done_lines = set()
        self.error = None
        self.finished = False
        self.refiner = refiner
        self.turn_frames = []
        self.pending_finals = deque()
        self.draining = False
        self.transcriber = Transcriber(str(model_dir), model_arch=arch, update_interval=0.1)
        self.stream = self.transcriber.create_stream(update_interval=0.1)
        self.stream.add_listener(self.on_event)
        self.stream.start()

    def on_event(self, event):
        kind = type(event).__name__
        if kind == "Error":
            self.error = getattr(event, "error", None) or RuntimeError("moonshine stream error")
            return
        line = getattr(event, "line", None)
        if line is None:
            return
        line_id = getattr(line, "line_id", None)
        if line_id in self.done_lines:
            return
        text = clean_text(getattr(line, "text", "") or "")
        complete = kind == "LineCompleted" or bool(getattr(line, "is_complete", False))
        if complete:
            if line_id is not None:
                self.done_lines.add(line_id)
            if self.refiner is not None:
                self.pending_finals.append(text)
            else:
                self.writer.finish(text)
        elif text:
            if self.refiner is not None and (self.pending_finals or self.draining):
                return
            self.writer.update(text)

    def _drain(self):
        self.draining = True
        try:
            while self.pending_finals:
                text = self.pending_finals.popleft()
                frames = self.turn_frames
                self.turn_frames = []
                if self.refiner is not None and frames and text:
                    try:
                        refined = clean_text(self.refiner.refine(frames, text))
                    except Exception as exc:
                        log(f"refine failed: {exc!r}")
                        refined = ""
                    if refined:
                        text = refined
                self.writer.finish(text)
        finally:
            self.draining = False

    def push(self, frame):
        if self.error is not None:
            raise RuntimeError(str(self.error))
        if self.refiner is not None:
            self._drain()
            self.turn_frames.append(frame)
        self.stream.add_audio(frame.tolist(), SAMPLE_RATE)
        if self.error is not None:
            raise RuntimeError(str(self.error))

    def finish(self):
        if self.finished:
            return
        self.finished = True
        try:
            self._drain()
            self.stream.stop()
        finally:
            self._drain()
            if self.writer.partial:
                self.writer.finish(self.writer.partial)
            try:
                self.stream.close()
            except Exception:
                pass
            try:
                self.transcriber.close()
            except Exception:
                pass


class WindowedEngine:
    def __init__(
        self,
        proto,
        decode,
        *,
        endpoint_ms,
        max_window_ms,
        min_utter_ms,
        min_new_ms,
        min_interval_ms,
        preroll_frames=2,
        min_final_samples=1600,
    ):
        self.decode = decode
        self.writer = TurnWriter(proto)
        self.endpoint_ms = endpoint_ms
        self.max_window_ms = max_window_ms
        self.min_utter_ms = min_utter_ms
        self.min_new_ms = min_new_ms
        self.min_interval_ms = min_interval_ms
        self.preroll_frames = preroll_frames
        self.min_final_samples = min_final_samples
        self.frames = deque()
        self.speech_active = False
        self.silence_frames = 0
        self.last_voice = 0
        self.decoded_frames = 0
        self.last_partial = ""
        self.noise = 0.002
        self.last_decode_end = 0.0
        self.last_decode_cost = 0.0

    def _threshold(self):
        return max(self.noise * 3.0, 0.005)

    def push(self, frame):
        rms = float(np.sqrt(float(np.mean(frame * frame))))
        voiced = rms > self._threshold()
        self.frames.append(frame)
        if voiced:
            if not self.speech_active:
                self.speech_active = True
                self.decoded_frames = min(self.decoded_frames, len(self.frames) - 1)
                self.last_decode_cost = 0.0
                self.last_decode_end = 0.0
            self.silence_frames = 0
            self.last_voice = len(self.frames)
        elif self.speech_active:
            self.silence_frames += 1
            self.noise = max(0.0005, 0.995 * self.noise + 0.005 * min(rms, 0.03))
        else:
            self.noise = max(0.0005, 0.9 * self.noise + 0.1 * min(rms, 0.03))
            while len(self.frames) > self.preroll_frames:
                self.frames.popleft()
                self.last_voice = max(0, self.last_voice - 1)
                self.decoded_frames = max(0, self.decoded_frames - 1)
            return

        if self.silence_frames * FRAME_MS >= self.endpoint_ms:
            self._finalize()
            return
        # Reaching max_window_ms mid-speech must not split the turn: keep
        # accumulating and only force a final at twice the window.
        if len(self.frames) * FRAME_MS >= self.max_window_ms * 2:
            self._finalize()
            return
        new_ms = (len(self.frames) - self.decoded_frames) * FRAME_MS
        if new_ms < self.min_new_ms or len(self.frames) * FRAME_MS < self.min_utter_ms:
            return
        now = time.monotonic()
        if self.last_decode_end > 0.0:
            wait_ms = max(self.min_interval_ms, self.last_decode_cost * 1100.0)
            if (now - self.last_decode_end) * 1000.0 < wait_ms:
                return
        self._partial()

    def _audio(self, count):
        count = min(count, len(self.frames))
        if count <= 0:
            return None
        if count == 1:
            return self.frames[0]
        return np.concatenate(list(self.frames)[:count])

    def _partial(self):
        audio = self._audio(len(self.frames))
        if audio is None:
            return
        started = time.monotonic()
        try:
            text = clean_text(self.decode(audio))
        except Exception as exc:
            log(f"partial decode failed: {exc!r}")
            text = None
        self.last_decode_end = time.monotonic()
        self.last_decode_cost = self.last_decode_end - started
        self.decoded_frames = len(self.frames)
        if text and text != self.last_partial:
            self.last_partial = text
            self.writer.update(text)

    def _finalize(self):
        end = min(self.last_voice, len(self.frames))
        audio = self._audio(end)
        text = ""
        if audio is not None and len(audio) >= self.min_final_samples:
            try:
                text = clean_text(self.decode(audio))
            except Exception as exc:
                log(f"final decode failed: {exc!r}")
                text = self.last_partial
        elif self.last_partial:
            text = self.last_partial
        self.writer.finish(text)
        self.frames.clear()
        self.speech_active = False
        self.silence_frames = 0
        self.last_voice = 0
        self.decoded_frames = 0
        self.last_partial = ""
        self.last_decode_end = 0.0
        self.last_decode_cost = 0.0

    def finish(self):
        if self.speech_active and self.last_voice > 0:
            self._finalize()
        elif self.last_partial:
            self.writer.finish(self.last_partial)
            self.last_partial = ""


def whisper_decoder(marker):
    from faster_whisper import WhisperModel

    model_dir = resolve_model_dir(marker)
    if model_dir is None:
        raise RuntimeError("whisper model directory missing")
    model = WhisperModel(str(model_dir), device="cpu", compute_type="int8", local_files_only=True)

    def decode(audio):
        segments, _info = model.transcribe(
            np.ascontiguousarray(audio, dtype=np.float32),
            language=WHISPER_LANGUAGE,
            task="transcribe",
            beam_size=1,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            without_timestamps=True,
            vad_filter=False,
            word_timestamps=False,
            suppress_blank=True,
        )
        parts = []
        for segment in segments:
            text = clean_text(getattr(segment, "text", ""))
            if text:
                parts.append(text)
        return " ".join(parts)

    return decode


def parakeet_decoder(marker):
    os.environ["HF_HUB_OFFLINE"] = "1"
    import onnx_asr

    model_dir = resolve_model_dir(marker)
    if model_dir is None:
        raise RuntimeError("parakeet model directory missing")
    model = onnx_asr.load_model(PARAKEET_MODEL, path=str(model_dir), quantization=PARAKEET_QUANTIZATION)

    def decode(audio):
        result = model.recognize(np.ascontiguousarray(audio, dtype=np.float32), sample_rate=SAMPLE_RATE)
        return clean_text(result if isinstance(result, str) else "")

    return decode


class ParakeetRefiner:
    def __init__(self, marker=None, decode=None):
        self.decode = decode or parakeet_decoder(marker)

    def window(self, frames):
        if not frames or len(frames) > REFINE_MAX_FRAMES:
            return None
        levels = [frame_rms(frame) for frame in frames]
        peak = max(levels)
        if peak < REFINE_FLOOR:
            return None
        gate = max(REFINE_FLOOR, peak * REFINE_PEAK_RATIO)
        voiced = [index for index, level in enumerate(levels) if level >= gate]
        if not voiced:
            return None
        start = max(0, voiced[0] - REFINE_PAD_FRAMES)
        end = min(len(frames), voiced[-1] + 1 + REFINE_PAD_FRAMES)
        window = frames[start:end]
        audio = window[0] if len(window) == 1 else np.concatenate(window)
        if len(audio) < REFINE_MIN_SAMPLES:
            return None
        return audio

    def refine(self, frames, fallback):
        fallback = clean_text(fallback)
        if not fallback:
            return fallback
        audio = self.window(frames)
        if audio is None:
            return fallback
        try:
            text = clean_text(self.decode(audio))
        except Exception as exc:
            log(f"refine decode failed: {exc!r}")
            return fallback
        return text or fallback


def load_refiner():
    try:
        marker = read_marker("parakeet")
        problem = marker_problem("parakeet", marker)
        if problem is not None:
            log(f"refine unavailable: parakeet {problem}")
            return None
        if not module_available("parakeet"):
            log("refine unavailable: parakeet package missing")
            return None
        return ParakeetRefiner(marker)
    except Exception as exc:
        log(f"refine unavailable: {exc!r}")
        return None


def load_engine(name, proto, refine=False):
    marker = read_marker(name)
    problem = marker_problem(name, marker)
    if problem is not None:
        raise RuntimeError(f"{name}: {problem}")
    if not module_available(name):
        raise RuntimeError(f"{name}: python package missing")
    if name == "moonshine":
        refiner = load_refiner() if refine else None
        return MoonshineEngine(proto, marker, refiner=refiner)
    if name == "whisper":
        return WindowedEngine(
            proto,
            whisper_decoder(marker),
            endpoint_ms=600,
            max_window_ms=16000,
            min_utter_ms=800,
            min_new_ms=480,
            min_interval_ms=250,
        )
    if name == "parakeet":
        return WindowedEngine(
            proto,
            parakeet_decoder(marker),
            endpoint_ms=560,
            max_window_ms=24000,
            min_utter_ms=480,
            min_new_ms=320,
            min_interval_ms=200,
        )
    raise RuntimeError("unknown engine")


def run_worker(engine_name, refine=False):
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    proto_fd = os.dup(1)
    devnull = os.open(os.devnull, os.O_WRONLY)
    os.dup2(devnull, 1)
    os.close(devnull)
    sys.stdout = sys.stderr
    proto = Protocol(proto_fd)
    cond = threading.Condition()
    state = {"queue": deque(), "closing": False, "dropped": 0}

    def push_frame(frame):
        with cond:
            if len(state["queue"]) >= MAX_QUEUED_FRAMES:
                state["queue"].popleft()
                state["dropped"] += 1
            state["queue"].append(frame)
            cond.notify()

    def worker():
        try:
            engine = load_engine(engine_name, proto, refine=refine)
        except Exception as exc:
            log(f"engine load failed: {exc!r}")
            proto.send({"type": "Error", "message": "speech engine unavailable"})
            os._exit(1)
        proto.send({"type": "Ready", "engine": engine_name, "refine": bool(getattr(engine, "refiner", None) is not None)})
        while True:
            with cond:
                while not state["queue"] and not state["closing"]:
                    cond.wait()
                if not state["queue"] and state["closing"]:
                    break
                frame = state["queue"].popleft()
            try:
                engine.push(frame)
            except Exception as exc:
                log(f"engine failed: {exc!r}")
                proto.send({"type": "Error", "message": "speech engine failed"})
                os._exit(1)
        try:
            engine.finish()
        except Exception as exc:
            log(f"engine flush failed: {exc!r}")
        proto.send({"type": "Done"})
        os._exit(0)

    threading.Thread(target=worker, name="voice-worker", daemon=True).start()

    def read_exact(count):
        chunks = []
        need = count
        while need > 0:
            try:
                chunk = os.read(0, need)
            except OSError:
                return None
            if not chunk:
                return None
            chunks.append(chunk)
            need -= len(chunk)
        return b"".join(chunks)

    while True:
        tag = read_exact(1)
        if tag is None:
            os._exit(0)
        if tag == b"A":
            payload = read_exact(FRAME_BYTES)
            if payload is None:
                os._exit(0)
            with cond:
                is_closing = state["closing"]
            if is_closing:
                continue
            frame = np.frombuffer(payload, dtype="<i2").astype(np.float32) / 32768.0
            push_frame(frame)
        elif tag == b"C":
            buf = bytearray()
            while True:
                ch = read_exact(1)
                if ch is None:
                    os._exit(0)
                if ch == b"\n":
                    break
                if len(buf) < 4096:
                    buf.extend(ch)
            try:
                message = json.loads(buf.decode("utf-8"))
            except Exception:
                message = None
            if isinstance(message, dict) and message.get("type") == "CloseStream":
                with cond:
                    state["closing"] = True
                    cond.notify()
        else:
            os._exit(2)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=ENGINES)
    parser.add_argument("--refine", action="store_true")
    parser.add_argument("--provision", choices=ENGINES)
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    if args.status:
        sys.stdout.write(json.dumps(status()) + "\n")
        sys.stdout.flush()
        return 0
    if args.provision:
        payload = provision(args.provision)
        sys.stdout.write(json.dumps({"ok": True, "engine": args.provision, "model_path": payload.get("model_path")}) + "\n")
        sys.stdout.flush()
        return 0
    if args.engine:
        run_worker(args.engine, refine=args.refine)
        return 0
    parser.print_help(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave

import numpy as np

import localVoice

ROOT = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(ROOT, "localVoice.py")
SAMPLE_RATE = 16000
FRAME_SAMPLES = 1280
FRAME_MS = 80
SPEECH_TEXT = "Add a blue rectangle to the canvas and move it to the left."
SAPI_SCRIPT = "; ".join(
    [
        "Add-Type -AssemblyName System.Speech",
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
        "try { $s.SelectVoice('Microsoft Zira Desktop') } catch { }",
        "$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)",
        "$s.SetOutputToWaveFile($env:SPOKE_TEST_WAV, $fmt)",
        "$s.Speak($env:SPOKE_TEST_TEXT)",
        "$s.SetOutputToNull()",
        "$s.Dispose()",
    ]
)


class Proto:
    def __init__(self):
        self.sent = []

    def send(self, obj):
        self.sent.append(obj)


class StubRefiner:
    def __init__(self, text=None, fail=False):
        self.text = text
        self.fail = fail
        self.calls = []

    def refine(self, frames, fallback):
        self.calls.append((len(frames), fallback))
        if self.fail:
            raise RuntimeError("stub refine failure")
        return self.text


def synth_frame(level, freq=220.0):
    if level <= 0:
        return np.zeros(FRAME_SAMPLES, dtype=np.float32)
    t = np.arange(FRAME_SAMPLES, dtype=np.float32) / SAMPLE_RATE
    return (level * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def silent(count):
    return [synth_frame(0.0) for _ in range(count)]


def voiced(count, level=0.08):
    return [synth_frame(level) for _ in range(count)]


def make_refiner(decode):
    refiner = localVoice.ParakeetRefiner.__new__(localVoice.ParakeetRefiner)
    refiner.decode = decode
    return refiner


def engine_status():
    try:
        result = subprocess.run([sys.executable, SCRIPT, "--status"], capture_output=True, text=True, timeout=30, check=False)
        data = json.loads(result.stdout.strip().splitlines()[-1])
        return {engine: data.get(engine) is True for engine in ("moonshine", "whisper", "parakeet")}
    except Exception:
        return {"moonshine": False, "whisper": False, "parakeet": False}


def synthesize_speech(text):
    if os.name != "nt":
        return None
    directory = tempfile.mkdtemp(prefix="spoke-refine-py-")
    wav = os.path.join(directory, "speech.wav")
    env = dict(os.environ, SPOKE_TEST_WAV=wav, SPOKE_TEST_TEXT=text)
    try:
        subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SAPI_SCRIPT],
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=30,
            check=False,
        )
        if not os.path.isfile(wav):
            return None
        with wave.open(wav, "rb") as handle:
            if handle.getnchannels() != 1 or handle.getsampwidth() != 2 or handle.getframerate() != SAMPLE_RATE:
                return None
            return handle.readframes(handle.getnframes())
    except Exception:
        return None
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def frames_of(pcm):
    frames = []
    for offset in range(0, len(pcm), FRAME_SAMPLES * 2):
        chunk = pcm[offset : offset + FRAME_SAMPLES * 2]
        if len(chunk) < FRAME_SAMPLES * 2:
            chunk = chunk + b"\x00" * (FRAME_SAMPLES * 2 - len(chunk))
        frames.append(chunk)
    return frames


def to_float(frame):
    return np.frombuffer(frame, dtype="<i2").astype(np.float32) / 32768.0


class Worker:
    def __init__(self, args):
        self.proc = subprocess.Popen(
            [sys.executable, SCRIPT] + args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.messages = []
        self.errors = []
        self.lock = threading.Lock()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()
        self.err_reader = threading.Thread(target=self._read_err, daemon=True)
        self.err_reader.start()

    def _read_err(self):
        for raw in iter(self.proc.stderr.readline, b""):
            with self.lock:
                self.errors.append(raw.decode("utf-8", "replace").rstrip())
                if len(self.errors) > 60:
                    del self.errors[0]

    def stderr_tail(self):
        with self.lock:
            return " | ".join(self.errors[-8:])

    def _read(self):
        for raw in iter(self.proc.stdout.readline, b""):
            raw = raw.strip()
            if not raw:
                continue
            try:
                message = json.loads(raw.decode("utf-8"))
            except Exception:
                continue
            if isinstance(message, dict):
                with self.lock:
                    self.messages.append(message)

    def snapshot(self):
        with self.lock:
            return list(self.messages)

    def send_frame(self, frame):
        try:
            self.proc.stdin.write(b"A" + frame)
            self.proc.stdin.flush()
        except OSError as exc:
            raise AssertionError(f"worker stdin closed (exit {self.proc.poll()}): {exc!r}: {self.stderr_tail()}") from exc

    def send_close(self):
        self.proc.stdin.write(b'C{"type":"CloseStream"}\n')
        self.proc.stdin.flush()

    def wait_for(self, predicate, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate(self.snapshot()):
                return True
            if self.proc.poll() is not None:
                time.sleep(0.15)
                return predicate(self.snapshot())
            time.sleep(0.02)
        return predicate(self.snapshot())

    def finish(self, timeout):
        try:
            self.proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            return None
        self.reader.join(timeout=2)
        return self.proc.returncode

    def kill(self):
        if self.proc.poll() is None:
            self.proc.kill()
        try:
            self.proc.wait(timeout=5)
        except Exception:
            pass


def test_refiner_uses_second_pass_text_and_trims_window():
    seen = {}

    def decode(audio):
        seen["samples"] = len(audio)
        return "  refined   final  "

    refiner = make_refiner(decode)
    frames = silent(5) + voiced(6) + silent(7)
    text = refiner.refine(frames, "moonshine draft")
    assert text == "refined final", text
    assert seen["samples"] == 10 * FRAME_SAMPLES, seen["samples"]


def test_refiner_keeps_moonshine_text_for_noise():
    calls = []

    def decode(audio):
        calls.append(len(audio))
        return "noise hallucination"

    refiner = make_refiner(decode)
    frames = [synth_frame(0.001) for _ in range(10)]
    assert refiner.refine(frames, "moonshine draft") == "moonshine draft"
    assert calls == [], calls


def test_refiner_keeps_moonshine_text_when_overlong():
    calls = []

    def decode(audio):
        calls.append(len(audio))
        return "refined"

    refiner = make_refiner(decode)
    frames = silent(2) + voiced(localVoice.REFINE_MAX_FRAMES)
    assert refiner.refine(frames, "moonshine draft") == "moonshine draft"
    assert calls == [], calls


def test_refiner_keeps_moonshine_text_when_decode_fails():
    def decode(audio):
        raise RuntimeError("decode boom")

    refiner = make_refiner(decode)
    frames = voiced(4)
    assert refiner.refine(frames, "moonshine draft") == "moonshine draft"


def test_refiner_keeps_moonshine_text_when_decode_is_empty():
    def decode(audio):
        return "   "

    refiner = make_refiner(decode)
    frames = voiced(4)
    assert refiner.refine(frames, "moonshine draft") == "moonshine draft"


def test_refiner_skips_empty_moonshine_text():
    calls = []

    def decode(audio):
        calls.append(len(audio))
        return "refined"

    refiner = make_refiner(decode)
    assert refiner.refine(voiced(4), "") == ""
    assert calls == [], calls


def test_refiner_skips_windows_shorter_than_the_minimum():
    calls = []

    def decode(audio):
        calls.append(len(audio))
        return "refined"

    refiner = make_refiner(decode)
    assert refiner.refine([synth_frame(0.08)], "moonshine draft") == "moonshine draft"
    assert calls == [], calls


def test_moonshine_engine_second_pass_replaces_the_final_and_keeps_partial():
    status = engine_status()
    if not status["moonshine"]:
        print("SKIP moonshine not provisioned")
        return
    pcm = synthesize_speech(SPEECH_TEXT)
    if pcm is None:
        print("SKIP offline speech synthesis unavailable")
        return
    marker = localVoice.read_marker("moonshine")
    if localVoice.marker_problem("moonshine", marker) is not None:
        print("SKIP moonshine marker invalid")
        return
    proto = Proto()
    refiner = StubRefiner(text="REFINED FINAL")
    engine = localVoice.MoonshineEngine(proto, marker, refiner=refiner)
    try:
        for frame in [to_float(chunk) for chunk in frames_of(pcm)] + [np.zeros(FRAME_SAMPLES, dtype=np.float32) for _ in range(12)]:
            engine.push(frame)
            time.sleep(FRAME_MS / 1000.0)
        engine.finish()
    finally:
        engine.finish()
    turns = [m for m in proto.sent if m["type"] == "TurnInfo"]
    finals = [m for m in turns if m["event"] == "EndOfTurn"]
    updates = [m for m in turns if m["event"] == "Update"]
    assert finals, proto.sent
    first = finals[0]
    assert first["transcript"] == "REFINED FINAL", first
    assert first["turn_index"] == 0, first
    assert updates, proto.sent
    assert all(m["transcript"] != "REFINED FINAL" for m in updates), proto.sent
    assert refiner.calls, refiner.calls


def test_moonshine_engine_falls_back_when_the_second_pass_fails():
    status = engine_status()
    if not status["moonshine"]:
        print("SKIP moonshine not provisioned")
        return
    pcm = synthesize_speech(SPEECH_TEXT)
    if pcm is None:
        print("SKIP offline speech synthesis unavailable")
        return
    marker = localVoice.read_marker("moonshine")
    if localVoice.marker_problem("moonshine", marker) is not None:
        print("SKIP moonshine marker invalid")
        return
    proto = Proto()
    refiner = StubRefiner(fail=True)
    engine = localVoice.MoonshineEngine(proto, marker, refiner=refiner)
    try:
        for frame in [to_float(chunk) for chunk in frames_of(pcm)] + [np.zeros(FRAME_SAMPLES, dtype=np.float32) for _ in range(12)]:
            engine.push(frame)
            time.sleep(FRAME_MS / 1000.0)
        engine.finish()
    finally:
        engine.finish()
    finals = [m for m in proto.sent if m["type"] == "TurnInfo" and m["event"] == "EndOfTurn"]
    assert finals, proto.sent
    text = finals[0]["transcript"]
    assert text and "REFINED" not in text, finals[0]
    assert refiner.calls, refiner.calls


def test_refine_worker_reports_refine_ready_and_a_clean_stop():
    status = engine_status()
    if not (status["moonshine"] and status["parakeet"]):
        print("SKIP moonshine or parakeet not provisioned")
        return
    pcm = synthesize_speech(SPEECH_TEXT)
    if pcm is None:
        print("SKIP offline speech synthesis unavailable")
        return
    worker = Worker(["--engine", "moonshine", "--refine"])
    try:
        ready = worker.wait_for(lambda ms: any(m.get("type") == "Ready" for m in ms), 60)
        assert ready, worker.snapshot()
        ready_message = next(m for m in worker.snapshot() if m.get("type") == "Ready")
        assert ready_message.get("refine") is True, ready_message
        frames = frames_of(pcm) + [b"\x00" * (FRAME_SAMPLES * 2) for _ in range(12)]
        for frame in frames:
            worker.send_frame(frame)
            time.sleep(FRAME_MS / 1000.0)
        got_final = worker.wait_for(
            lambda ms: any(m.get("type") == "TurnInfo" and m.get("event") == "EndOfTurn" and m.get("turn_index") == 0 for m in ms),
            45,
        )
        assert got_final, worker.snapshot()
        worker.send_close()
        code = worker.finish(20)
    finally:
        worker.kill()
    messages = worker.snapshot()
    assert code == 0, code
    assert any(m.get("type") == "Done" for m in messages), messages
    turns = [m for m in messages if m.get("type") == "TurnInfo"]
    events = [m for m in turns if m.get("turn_index") == 0]
    finals = [m for m in events if m.get("event") == "EndOfTurn"]
    assert len(finals) == 1, events
    text = str(finals[0].get("transcript", "")).lower()
    for word in ("blue", "rectang", "canvas"):
        assert word in text, (word, text)
    updates = [m for m in events if m.get("event") == "Update" and str(m.get("transcript", "")).strip()]
    assert updates, events
    first_update = events.index(updates[0])
    final_index = events.index(finals[0])
    assert first_update < final_index, events


def test_plain_worker_reports_refine_false():
    status = engine_status()
    if not status["moonshine"]:
        print("SKIP moonshine not provisioned")
        return
    worker = Worker(["--engine", "moonshine"])
    try:
        ready = worker.wait_for(lambda ms: any(m.get("type") == "Ready" for m in ms), 60)
        assert ready, worker.snapshot()
        worker.send_close()
        code = worker.finish(20)
    finally:
        worker.kill()
    assert code == 0, code
    ready_message = next(m for m in worker.snapshot() if m.get("type") == "Ready")
    assert ready_message.get("refine") is False, ready_message


def main():
    tests = [
        test_refiner_uses_second_pass_text_and_trims_window,
        test_refiner_keeps_moonshine_text_for_noise,
        test_refiner_keeps_moonshine_text_when_overlong,
        test_refiner_keeps_moonshine_text_when_decode_fails,
        test_refiner_keeps_moonshine_text_when_decode_is_empty,
        test_refiner_skips_empty_moonshine_text,
        test_refiner_skips_windows_shorter_than_the_minimum,
        test_moonshine_engine_second_pass_replaces_the_final_and_keeps_partial,
        test_moonshine_engine_falls_back_when_the_second_pass_fails,
        test_refine_worker_reports_refine_ready_and_a_clean_stop,
        test_plain_worker_reports_refine_false,
    ]
    failures = 0
    for run in tests:
        name = run.__name__
        started = time.monotonic()
        try:
            run()
        except AssertionError as exc:
            failures += 1
            print(f"FAIL {name}: {exc!r}")
        except Exception as exc:
            failures += 1
            print(f"ERROR {name}: {exc!r}")
        else:
            print(f"PASS {name} ({time.monotonic() - started:.1f}s)")
    print(f"{len(tests)} refine test(s), {failures} failure(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
